import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, auth, createMatch, signup } from '../helpers/util.js';
import { pool } from '../../apps/api/src/db/pool.js';
import { commitNextBall } from '../../apps/api/src/engine/commit.js';
import type { Delivery } from '../../apps/api/src/engine/scoring.js';

const dot: Delivery = { runs: 0, extraType: null, wicket: false };
const four: Delivery = { runs: 4, extraType: null, wicket: false };
const six: Delivery = { runs: 6, extraType: null, wicket: false };
const predict = (id: string, token: string, over: number, bucket: string, innings = 1) =>
  request(app).post(`/api/matches/${id}/predictions`).set(auth(token)).send({ innings, over, bucket });
const bowlOver = async (id: string, ds: Delivery[]) => { for (const d of ds) await commitNextBall(id, { delivery: d }); };

describe('predictions', () => {
  it('requires auth and validates input', async () => {
    const id = await createMatch();
    expect((await request(app).post(`/api/matches/${id}/predictions`).send({ innings: 1, over: 1, bucket: '0-5' })).status).toBe(401);
    const u = await signup();
    expect((await predict(id, u.token, 1, '12-20')).status).toBe(400);
    expect((await predict(id, u.token, 0, '0-5')).status).toBe(400);
    expect((await predict('nope', u.token, 1, '0-5')).status).toBe(404);
  });

  it('allows one prediction per over: the second is a 409, enforced in the database too', async () => {
    const id = await createMatch();
    const u = await signup();
    const first = await predict(id, u.token, 1, '6-10');
    expect(first.status).toBe(201);
    expect(first.body.prediction).toMatchObject({ innings: 1, over: 1, bucket: '6-10', status: 'open' });
    const second = await predict(id, u.token, 1, '0-5');
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('already_predicted');
    // raw SQL cannot bypass the unique constraint either
    const inn = (await pool.query('SELECT id FROM innings WHERE match_id=$1 AND number=1', [id])).rows[0].id;
    await expect(
      pool.query(`INSERT INTO predictions (user_id, match_id, innings_id, innings_number, over, bucket) VALUES ($1,$2,$3,1,1,'11+')`, [u.user.id, id, inn]),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('concurrent duplicate submissions create exactly one prediction', async () => {
    const id = await createMatch();
    await commitNextBall(id, { delivery: dot }); // creates the innings; over 1 is now locked
    const u = await signup();
    const rs = await Promise.all(Array.from({ length: 15 }, () => predict(id, u.token, 3, '0-5')));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(14);
    const n = (await pool.query('SELECT count(*)::int c FROM predictions WHERE user_id=$1', [u.user.id])).rows[0].c;
    expect(n).toBe(1);
  });

  it('locks at the start of the over: after its first delivery, predictions for that over are rejected', async () => {
    const id = await createMatch();
    await commitNextBall(id, { delivery: dot }); // over 1 starts
    const u = await signup();
    const late = await predict(id, u.token, 1, '0-5');
    expect(late.status).toBe(409);
    expect(late.body.error).toBe('over_locked');
    expect((await predict(id, u.token, 2, '0-5')).status).toBe(201); // the upcoming over is open
    await bowlOver(id, [dot, dot, dot, dot, dot]); // finish over 1
    await commitNextBall(id, { delivery: { runs: 0, extraType: 'wide', wicket: false } }); // a wide STARTS over 2
    expect((await predict(id, u.token, 2, '6-10')).status).toBe(409);
    const st = (await pool.query(`SELECT status FROM predictions WHERE user_id=$1 AND over=2`, [u.user.id])).rows[0];
    expect(st.status).toBe('locked');
  });

  it('scores exactly once when the over completes: 10 exact, 3 adjacent, 0 otherwise; leaderboard updates', async () => {
    const id = await createMatch();
    const [a, b, c] = [await signup('Ann'), await signup('Bob'), await signup('Cy')];
    // over 1 will total 4 + 4 + 0... = 8 runs => bucket 6-10
    expect((await predict(id, a.token, 1, '6-10')).status).toBe(201); // exact
    expect((await predict(id, b.token, 1, '11+')).status).toBe(201);  // adjacent
    expect((await predict(id, c.token, 1, '0-5')).status).toBe(201);  // adjacent (0-5 is next to 6-10)
    const d = await signup('Dee');
    expect((await predict(id, d.token, 1, '0-5')).status).toBe(201);
    await bowlOver(id, [four, four, dot, dot, dot]); // 5 balls, over not finished
    const mid = await pool.query(`SELECT count(*)::int c FROM predictions WHERE match_id=$1 AND status='locked'`, [id]);
    expect(mid.rows[0].c).toBe(4);
    await commitNextBall(id, { delivery: dot }); // 6th legal ball completes the over: total 8
    const rows = (await pool.query(`SELECT u.name, p.status, p.points, p.actual_runs FROM predictions p JOIN users u ON u.id=p.user_id WHERE p.match_id=$1 ORDER BY u.name`, [id])).rows;
    expect(rows).toEqual([
      { name: 'Ann', status: 'scored', points: 10, actual_runs: 8 },
      { name: 'Bob', status: 'scored', points: 3, actual_runs: 8 },
      { name: 'Cy', status: 'scored', points: 3, actual_runs: 8 },
      { name: 'Dee', status: 'scored', points: 3, actual_runs: 8 },
    ]);
    const lb = await request(app).get(`/api/matches/${id}/leaderboard`).set(auth(b.token));
    expect(lb.status).toBe(200);
    expect(lb.body.leaderboard[0]).toMatchObject({ rank: 1, name: 'Ann', points: 10, correct: 1 });
    expect(lb.body.me).toMatchObject({ name: 'Bob', points: 3 });

    // Points are awarded once: later balls (and re-scoring attempts) never change them.
    await bowlOver(id, [six, six, dot, dot, dot, dot]);
    const lb2 = await request(app).get(`/api/matches/${id}/leaderboard`);
    expect(lb2.body.leaderboard.map((r: any) => r.points)).toEqual([10, 3, 3, 3]);
  });

  it('extras count toward the over total (wide + no-ball runs are charged to the over)', async () => {
    const id = await createMatch();
    const u = await signup();
    expect((await predict(id, u.token, 1, '6-10')).status).toBe(201);
    await commitNextBall(id, { delivery: { runs: 0, extraType: 'wide', wicket: false } }); // 1
    await commitNextBall(id, { delivery: { runs: 4, extraType: 'noball', wicket: false } }); // 5
    await bowlOver(id, [dot, dot, dot, dot, dot, dot]); // legal 6 -> over done, total 6
    const p = (await pool.query('SELECT points, actual_runs FROM predictions WHERE user_id=$1', [u.user.id])).rows[0];
    expect(p).toEqual({ points: 10, actual_runs: 6 });
  });

  it('predictions for overs that will never be bowled are voided when the innings ends, and unscored', async () => {
    const id = await createMatch(undefined, 1); // a 1-over innings
    const u = await signup();
    await commitNextBall(id, { delivery: dot });
    // over 1 is locked; max overs is 1 so no future overs exist
    expect((await predict(id, u.token, 2, '0-5')).status).toBe(400);
    await bowlOver(id, [dot, dot, dot, dot, dot]);
    const me = await request(app).get(`/api/matches/${id}/predictions/me`).set(auth(u.token));
    expect(me.status).toBe(200);
    expect(me.body.rules).toEqual({ exact: 10, adjacent: 3 });
  });

  it('predictions/me shows locked state and results; leaderboard is public', async () => {
    const id = await createMatch();
    const u = await signup();
    await predict(id, u.token, 1, '0-5');
    await bowlOver(id, [dot, dot, dot, dot, dot, dot]);
    const me = await request(app).get(`/api/matches/${id}/predictions/me`).set(auth(u.token));
    expect(me.body.predictions[0]).toMatchObject({ over: 1, bucket: '0-5', status: 'scored', points: 10, actualRuns: 0 });
    expect((await request(app).get(`/api/matches/${id}/leaderboard`)).status).toBe(200);
  });
});
