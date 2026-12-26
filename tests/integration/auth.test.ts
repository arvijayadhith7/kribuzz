import { describe, expect, it } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { app, adminToken, auth, createMatch, signup } from '../helpers/util.js';
import { pool } from '../../apps/api/src/db/pool.js';

describe('auth and roles', () => {
  it('signup returns token + user and ALWAYS creates a fan, even if the body asks for admin', async () => {
    const r = await request(app).post('/api/auth/signup').send({ email: 'Sneaky@Test.io', password: 'password123', name: 'Sneaky', role: 'admin' });
    expect(r.status).toBe(201);
    expect(r.body.token).toEqual(expect.any(String));
    expect(r.body.user).toMatchObject({ email: 'sneaky@test.io', name: 'Sneaky', role: 'fan' });
    expect(r.body.user.password_hash).toBeUndefined();
    expect(r.body.user.password).toBeUndefined();
    const row = (await pool.query('SELECT role, password_hash FROM users WHERE email=$1', ['sneaky@test.io'])).rows[0];
    expect(row.role).toBe('fan');
    expect(row.password_hash).not.toContain('password123');
    expect(row.password_hash).toMatch(/^\$2[aby]\$/);
  });

  it('rejects duplicate emails (case-insensitive) and invalid input', async () => {
    const a = { email: 'dup@test.io', password: 'password123', name: 'Dup' };
    expect((await request(app).post('/api/auth/signup').send(a)).status).toBe(201);
    expect((await request(app).post('/api/auth/signup').send({ ...a, email: 'DUP@test.io' })).status).toBe(409);
    expect((await request(app).post('/api/auth/signup').send({ ...a, email: 'bad' })).status).toBe(400);
    expect((await request(app).post('/api/auth/signup').send({ ...a, email: 'x@y.io', password: 'short' })).status).toBe(400);
    expect((await request(app).post('/api/auth/signup').send({})).status).toBe(400);
  });

  it('login works, and a wrong password / unknown email give the same 401', async () => {
    const u = await signup();
    const ok = await request(app).post('/api/auth/login').send({ email: u.email, password: 'password123' });
    expect(ok.status).toBe(200);
    expect(ok.body.user.id).toBe(u.user.id);
    const bad = await request(app).post('/api/auth/login').send({ email: u.email, password: 'wrongpassword' });
    const unknown = await request(app).post('/api/auth/login').send({ email: 'nobody@test.io', password: 'password123' });
    expect(bad.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(bad.body.message).toBe(unknown.body.message);
  });

  it('protected routes need a valid bearer token', async () => {
    expect((await request(app).get('/api/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/auth/me').set('Authorization', 'Bearer garbage')).status).toBe(401);
    const u = await signup();
    const me = await request(app).get('/api/auth/me').set(auth(u.token));
    expect(me.body.user).toMatchObject({ id: u.user.id, role: 'fan' });
  });

  it('a fan cannot invoke admin simulation; unauthenticated gets 401; admin succeeds', async () => {
    const id = await createMatch();
    const fan = await signup();
    expect((await request(app).post(`/api/matches/${id}/simulate`).send({ action: 'ball' })).status).toBe(401);
    const denied = await request(app).post(`/api/matches/${id}/simulate`).set(auth(fan.token)).send({ action: 'ball' });
    expect(denied.status).toBe(403);
    expect((await pool.query('SELECT latest_seq FROM matches WHERE id=$1', [id])).rows[0].latest_seq).toBe(0);
    const ok = await request(app).post(`/api/matches/${id}/simulate`).set(auth(await adminToken())).send({ action: 'ball' });
    expect(ok.status).toBe(200);
    expect(ok.body.seq).toBe(1);
  });

  it('role claims inside a token are not trusted: the database decides', async () => {
    const id = await createMatch();
    const fan = await signup();
    const forged = jwt.sign({ sub: fan.user.id, role: 'admin' }, 'test-secret-test-secret-123456', { algorithm: 'HS256' });
    expect((await request(app).post(`/api/matches/${id}/simulate`).set(auth(forged)).send({ action: 'ball' })).status).toBe(403);
    const wrongKey = jwt.sign({ sub: fan.user.id, role: 'admin' }, 'some-other-secret-value-xx', { algorithm: 'HS256' });
    expect((await request(app).get('/api/auth/me').set(auth(wrongKey))).status).toBe(401);
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: fan.user.id })).toString('base64url')}.`;
    expect((await request(app).get('/api/auth/me').set(auth(none))).status).toBe(401);
    const expired = jwt.sign({ sub: fan.user.id }, 'test-secret-test-secret-123456', { algorithm: 'HS256', expiresIn: -10 });
    expect((await request(app).get('/api/auth/me').set(auth(expired))).status).toBe(401);
  });

  it('simulate validates its body and the admin metrics endpoint is admin only', async () => {
    const id = await createMatch();
    const admin = await adminToken();
    expect((await request(app).post(`/api/matches/${id}/simulate`).set(auth(admin)).send({ action: 'explode' })).status).toBe(400);
    expect((await request(app).get('/api/metrics')).status).toBe(401);
    expect((await request(app).get('/api/metrics').set(auth((await signup()).token))).status).toBe(403);
    expect((await request(app).get('/api/metrics').set(auth(admin))).status).toBe(200);
  });
});
