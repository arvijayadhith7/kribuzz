import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, adminToken, auth, createMatch, signup } from '../helpers/util.js';
import { commitNextBall } from '../../apps/api/src/engine/commit.js';
import { mulberry32 } from '../../apps/api/src/engine/generator.js';

describe('required API contract (section 12)', () => {
  it('GET /api/health -> {status:"ok"}', async () => {
    const r = await request(app).get('/api/health');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'ok' });
  });

  it('POST /api/auth/signup and /login return {token, user}', async () => {
    const email = `c-${Date.now()}@test.io`;
    const s = await request(app).post('/api/auth/signup').send({ email, password: 'password123', name: 'C' });
    expect(s.status).toBe(201);
    expect(s.body).toEqual({ token: expect.any(String), user: { id: expect.any(String), email, name: 'C', role: 'fan' } });
    const l = await request(app).post('/api/auth/login').send({ email, password: 'password123' });
    expect(l.status).toBe(200);
    expect(l.body).toEqual({ token: expect.any(String), user: { id: s.body.user.id, email, name: 'C', role: 'fan' } });
  });

  it('GET /api/matches lists the always-live demo match (id "demo")', async () => {
    const r = await request(app).get('/api/matches');
    expect(r.status).toBe(200);
    const demo = r.body.matches.find((m: any) => m.id === 'demo');
    expect(demo).toMatchObject({ id: 'demo', status: 'live', latestSeq: expect.any(Number), teamA: expect.any(String), teamB: expect.any(String) });
  });

  it('GET /api/matches/:id/balls?since= returns {balls:[...]} in ascending sequence, since is exclusive', async () => {
    const id = await createMatch();
    for (let i = 0; i < 12; i++) await commitNextBall(id, { rng: mulberry32(i) });
    const all = await request(app).get(`/api/matches/${id}/balls?since=0`);
    expect(all.body.balls.map((b: any) => b.seq)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    const part = await request(app).get(`/api/matches/${id}/balls?since=9`);
    expect(part.body.balls.map((b: any) => b.seq)).toEqual([10, 11, 12]);
    expect((await request(app).get(`/api/matches/${id}/balls?since=12`)).body.balls).toEqual([]);
    expect((await request(app).get(`/api/matches/${id}/balls`)).body.balls).toHaveLength(12);
    expect((await request(app).get(`/api/matches/${id}/balls?since=-1`)).status).toBe(400);
    expect((await request(app).get(`/api/matches/${id}/balls?since=x`)).status).toBe(400);
    expect((await request(app).get('/api/matches/nope/balls')).status).toBe(404);
    const b = part.body.balls[0];
    expect(b).toMatchObject({
      matchId: id, seq: 10, over: expect.any(Number), batter: expect.any(String), bowler: expect.any(String), runs: expect.any(Number),
      extras: expect.any(Number), wicket: expect.any(Boolean), legal: expect.any(Boolean),
      score: { runs: expect.any(Number), wickets: expect.any(Number), legalBalls: expect.any(Number), overs: expect.any(String) },
    });
  });

  it('prediction / leaderboard / chat / ask / simulate shapes', async () => {
    const id = await createMatch();
    const u = await signup();
    const p = await request(app).post(`/api/matches/${id}/predictions`).set(auth(u.token)).send({ innings: 1, over: 2, bucket: '6-10' });
    expect(p.status).toBe(201);
    expect(p.body.prediction).toMatchObject({ innings: 1, over: 2, bucket: '6-10' });
    const lb = await request(app).get(`/api/matches/${id}/leaderboard`);
    expect(lb.status).toBe(200);
    expect(Array.isArray(lb.body.leaderboard)).toBe(true);
    const c = await request(app).post(`/api/matches/${id}/chat`).set(auth(u.token)).send({ text: 'hello' });
    expect(c.status).toBe(201);
    expect(c.body.message).toMatchObject({ text: 'hello' });
    const a = await request(app).post(`/api/matches/${id}/ask`).send({ question: 'what is the score' });
    expect(a.status).toBe(200);
    expect(a.body.answer).toEqual(expect.any(String));
    const s = await request(app).post(`/api/matches/${id}/simulate`).set(auth(await adminToken())).send({ action: 'over' });
    expect(s.status).toBe(200);
  });

  it('errors are JSON with a stable shape; unknown API routes 404; malformed JSON 400', async () => {
    const r = await request(app).get('/api/nope');
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ error: 'not_found' });
    const bad = await request(app).post('/api/auth/login').set('content-type', 'application/json').send('{oops');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_json');
    const unauth = await request(app).post('/api/matches/demo/predictions').send({});
    expect(unauth.status).toBe(401);
    expect(unauth.body.error).toBe('unauthorized');
  });

  it('CORS only allows configured origins; security headers are set', async () => {
    const ok = await request(app).get('/api/health').set('Origin', 'http://localhost:3000');
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    const evil = await request(app).get('/api/health').set('Origin', 'https://evil.example');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
  });
});
