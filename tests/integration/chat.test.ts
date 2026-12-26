import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, auth, createMatch, signup } from '../helpers/util.js';
import { pool } from '../../apps/api/src/db/pool.js';
import { setLlm } from '../../apps/api/src/lib/llm.js';

afterEach(() => setLlm(null));
const say = (id: string, token: string, text: string) => request(app).post(`/api/matches/${id}/chat`).set(auth(token)).send({ text });

describe('fan chat', () => {
  it('requires authentication', async () => {
    const id = await createMatch();
    expect((await request(app).post(`/api/matches/${id}/chat`).send({ text: 'hi' })).status).toBe(401);
  });

  it('accepts clean messages, persists them, and lists them in history', async () => {
    const id = await createMatch();
    const u = await signup('Chatty');
    const r = await say(id, u.token, 'What a shot!');
    expect(r.status).toBe(201);
    expect(r.body.message).toMatchObject({ text: 'What a shot!', matchId: id, user: { name: 'Chatty' } });
    const h = await request(app).get(`/api/matches/${id}/chat`);
    expect(h.body.messages.map((m: any) => m.text)).toEqual(['What a shot!']);
    const ev = await pool.query(`SELECT payload FROM outbox_events WHERE match_id=$1 AND type='chat'`, [id]);
    expect(ev.rowCount).toBe(1);
  });

  it('enforces 5 messages per 10 seconds per user with a 429 and Retry-After; other users are unaffected', async () => {
    const id = await createMatch();
    const u = await signup();
    const other = await signup();
    for (let i = 0; i < 5; i++) expect((await say(id, u.token, `msg ${i}`)).status).toBe(201);
    const sixth = await say(id, u.token, 'msg 6');
    expect(sixth.status).toBe(429);
    expect(sixth.body.error).toBe('rate_limited');
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect((await say(id, other.token, 'hello')).status).toBe(201);
    const stored = (await pool.query('SELECT count(*)::int c FROM chat_messages WHERE user_id=$1', [u.user.id])).rows[0].c;
    expect(stored).toBe(5);
  });

  it('the window slides: after it passes, the user can post again', async () => {
    const id = await createMatch();
    const u = await signup();
    for (let i = 0; i < 5; i++) await say(id, u.token, `m${i}`);
    expect((await say(id, u.token, 'blocked')).status).toBe(429);
    await new Promise((r) => setTimeout(r, 10_200));
    expect((await say(id, u.token, 'after the window')).status).toBe(201);
  }, 20_000);

  it('abusive messages return 422, are never persisted and never broadcast', async () => {
    const id = await createMatch();
    const u = await signup();
    const r = await say(id, u.token, 'you are a stupid idiot, f*** off');
    expect(r.status).toBe(422);
    expect(r.body.error).toBe('message_rejected');
    expect((await pool.query('SELECT count(*)::int c FROM chat_messages WHERE match_id=$1', [id])).rows[0].c).toBe(0);
    expect((await pool.query(`SELECT count(*)::int c FROM outbox_events WHERE match_id=$1 AND type='chat'`, [id])).rows[0].c).toBe(0);
    expect((await request(app).get(`/api/matches/${id}/chat`)).body.messages).toEqual([]);
  });

  it('validates the text (empty, too long, wrong type)', async () => {
    const id = await createMatch();
    const u = await signup();
    expect((await say(id, u.token, '   ')).status).toBe(400);
    expect((await say(id, u.token, 'x'.repeat(281))).status).toBe(400);
    expect((await request(app).post(`/api/matches/${id}/chat`).set(auth(u.token)).send({ text: 42 })).status).toBe(400);
  });

  it('fails closed with a retryable 503 when the configured moderator is down; nothing is stored or broadcast', async () => {
    const id = await createMatch();
    const u = await signup();
    setLlm({ name: 'down', complete: async () => { throw new Error('provider outage'); } });
    const r = await say(id, u.token, 'perfectly polite message');
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({ error: 'moderation_unavailable', retryable: true });
    expect((await pool.query('SELECT count(*)::int c FROM chat_messages WHERE match_id=$1', [id])).rows[0].c).toBe(0);
    setLlm(null);
    expect((await say(id, (await signup()).token, 'works again')).status).toBe(201);
  });
});
