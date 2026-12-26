import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { app, auth, createMatch, signup } from '../helpers/util.js';
import { pool } from '../../apps/api/src/db/pool.js';
import { commitNextBall, LeaseLostError, resetMatch } from '../../apps/api/src/engine/commit.js';
import { acquireLease, Simulator } from '../../apps/api/src/engine/simulator.js';
import { publishOutboxBatch } from '../../apps/api/src/engine/outbox.js';
import { mulberry32 } from '../../apps/api/src/engine/generator.js';
import type { Delivery } from '../../apps/api/src/engine/scoring.js';
import { redis } from '../../apps/api/src/lib/redis.js';

const dot: Delivery = { runs: 0, extraType: null, wicket: false };
const out: Delivery = { runs: 0, extraType: null, wicket: true, wicketType: 'bowled' };

describe('durable ball history and sequence', () => {
  it('concurrent commits get unique, gap-free, increasing sequence numbers', async () => {
    const id = await createMatch();
    const rs = await Promise.all(Array.from({ length: 20 }, () => commitNextBall(id, { rng: mulberry32(3) })));
    const seqs = rs.map((r) => r.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const db = (await pool.query('SELECT seq FROM balls WHERE match_id=$1 ORDER BY seq', [id])).rows.map((r) => r.seq);
    expect(db).toEqual(seqs);
    expect((await pool.query('SELECT latest_seq FROM matches WHERE id=$1', [id])).rows[0].latest_seq).toBe(20);
  });

  it('unique (match_id, seq) is enforced by the database', async () => {
    const id = await createMatch();
    await commitNextBall(id, { delivery: dot });
    await expect(pool.query(
      `INSERT INTO balls (match_id, seq, innings_id, cycle, over, ball_in_over, batter_id, non_striker_id, bowler_id, runs, extras, legal, score_runs, score_wickets, score_legal_balls)
       SELECT match_id, seq, innings_id, cycle, over, ball_in_over, batter_id, non_striker_id, bowler_id, runs, extras, legal, score_runs, score_wickets, score_legal_balls FROM balls WHERE match_id=$1`, [id],
    )).rejects.toMatchObject({ code: '23505' });
  });

  it('the sequence is monotonic across innings and across repeated match cycles; it is never reset', async () => {
    const id = await createMatch(undefined, 1); // 1 over per innings
    let seqs: number[] = [];
    let cycles = 0;
    for (let i = 0; i < 80; i++) {
      const r = await commitNextBall(id, { rng: mulberry32(i + 1) });
      seqs.push(r.seq);
      if (r.cycleCompleted) cycles++;
    }
    expect(cycles).toBeGreaterThanOrEqual(2);
    expect(seqs).toEqual(Array.from({ length: 80 }, (_, i) => i + 1));
    const m = (await pool.query('SELECT cycle, latest_seq FROM matches WHERE id=$1', [id])).rows[0];
    expect(m.latest_seq).toBe(80);
    expect(m.cycle).toBeGreaterThanOrEqual(3);
  });

  it('a reset starts a new cycle without resetting the sequence; non-ball events carry no seq', async () => {
    const id = await createMatch();
    for (let i = 0; i < 4; i++) await commitNextBall(id, { delivery: dot });
    await resetMatch(id);
    const r = await commitNextBall(id, { delivery: dot });
    expect(r.seq).toBe(5);
    const ev = (await pool.query(`SELECT type, seq FROM outbox_events WHERE match_id=$1`, [id])).rows;
    expect(ev.filter((e) => e.type === 'ball').every((e) => e.seq !== null)).toBe(true);
    expect(ev.filter((e) => e.type !== 'ball').every((e) => e.seq === null)).toBe(true);
  });

  it('a chase ends the moment the target is passed, and the result is recorded', async () => {
    const id = await createMatch(undefined, 1);
    const six: Delivery = { runs: 6, extraType: null, wicket: false };
    for (let i = 0; i < 6; i++) await commitNextBall(id, { delivery: six }); // 36 -> target 37
    const m = (await pool.query('SELECT current_innings FROM matches WHERE id=$1', [id])).rows[0];
    expect(m.current_innings).toBe(2);
    let ended = false;
    for (let i = 0; i < 6 && !ended; i++) ended = (await commitNextBall(id, { delivery: six })).cycleCompleted;
    const r = (await pool.query('SELECT result, cycle FROM matches WHERE id=$1', [id])).rows[0];
    expect(r.cycle).toBe(2);
    expect(r.result).toMatch(/won by|tied/);
  });

  it('predictions on overs that can never be bowled are voided when the innings ends all out', async () => {
    const id = await createMatch();
    const u = await signup();
    await request(app).post(`/api/matches/${id}/predictions`).set(auth(u.token)).send({ innings: 1, over: 4, bucket: '0-5' });
    for (let i = 0; i < 10; i++) await commitNextBall(id, { delivery: out });
    const p = (await pool.query(`SELECT status, points FROM predictions WHERE user_id=$1`, [u.user.id])).rows[0];
    expect(p).toEqual({ status: 'void', points: null });
    expect((await pool.query('SELECT status, wickets FROM innings WHERE match_id=$1 AND number=1', [id])).rows[0]).toEqual({ status: 'completed', wickets: 10 });
  });
});

describe('simulator ownership (database lease with fencing)', () => {
  it('only one owner at a time; the fencing token increases on takeover and stale owners are rejected', async () => {
    const id = await createMatch();
    const a = `A-${randomUUID()}`, b = `B-${randomUUID()}`;
    const fa = await acquireLease(id, a);
    expect(fa).toBe(1);
    expect(await acquireLease(id, b)).toBeNull(); // live lease held by A
    expect(await acquireLease(id, a)).toBe(1); // renewal keeps the token

    await commitNextBall(id, { fence: { owner: a, fence: fa! }, delivery: dot }); // A may commit

    await pool.query(`UPDATE simulator_leases SET expires_at = now() - interval '1 second' WHERE match_id=$1`, [id]); // A stalls
    const fb = await acquireLease(id, b);
    expect(fb).toBe(2);

    await expect(commitNextBall(id, { fence: { owner: a, fence: fa! }, delivery: dot })).rejects.toBeInstanceOf(LeaseLostError); // zombie A is fenced off
    await commitNextBall(id, { fence: { owner: b, fence: fb! }, delivery: dot });
    expect((await pool.query('SELECT count(*)::int c FROM balls WHERE match_id=$1', [id])).rows[0].c).toBe(2); // no duplicate generation
  });

  it('two simulators racing over the same match: exactly one generates balls', async () => {
    const id = await createMatch();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => acquireLease(id, `racer-${i}`)));
    expect(results.filter((x) => x !== null)).toHaveLength(1);
  });

  it('a running Simulator produces balls on its interval and releases the lease on stop', async () => {
    const id = await createMatch();
    await pool.query('UPDATE matches SET sim_interval_ms=150 WHERE id=$1', [id]);
    // other matches (demo, earlier tests) also exist; we only assert on this one
    const sim = new Simulator();
    await sim.start();
    await new Promise((r) => setTimeout(r, 1600));
    const n = (await pool.query('SELECT count(*)::int c FROM balls WHERE match_id=$1', [id])).rows[0].c;
    expect(n).toBeGreaterThanOrEqual(5);
    await pool.query('UPDATE matches SET sim_paused=true WHERE id=$1', [id]);
    await new Promise((r) => setTimeout(r, 500));
    const paused = (await pool.query('SELECT count(*)::int c FROM balls WHERE match_id=$1', [id])).rows[0].c;
    await new Promise((r) => setTimeout(r, 600));
    expect((await pool.query('SELECT count(*)::int c FROM balls WHERE match_id=$1', [id])).rows[0].c).toBe(paused);
    await sim.stop();
    const l = (await pool.query('SELECT expires_at < now() AS expired FROM simulator_leases WHERE match_id=$1', [id])).rows[0];
    expect(l.expired).toBe(true);
  }, 15_000);
});

describe('transactional outbox', () => {
  it('ball, score and outbox event are committed together; publisher delivers in order and marks published', async () => {
    const id = await createMatch();
    const received: any[] = [];
    const { createRedis } = await import('../../apps/api/src/lib/redis.js');
    const sub = createRedis('test-sub');
    await sub.subscribe(`km:m:${id}`);
    sub.on('message', (_c, m) => received.push(JSON.parse(m)));
    await pool.query(`UPDATE outbox_events SET status='published' WHERE status='pending'`); // isolate from other tests' leftovers
    for (let i = 0; i < 6; i++) await commitNextBall(id, { delivery: dot });
    const total = (await pool.query(`SELECT count(*)::int c FROM outbox_events WHERE match_id=$1`, [id])).rows[0].c;
    expect(total).toBe(7); // 6 balls + over_result, written in the same transactions as the balls
    while ((await publishOutboxBatch()) > 0) { /* drain */ }
    await new Promise((r) => setTimeout(r, 200));
    const balls = received.filter((m) => m.type === 'ball').map((m) => m.seq);
    expect(balls).toEqual([1, 2, 3, 4, 5, 6]);
    expect(received.some((m) => m.type === 'over_result')).toBe(true);
    expect((await pool.query(`SELECT count(*)::int c FROM outbox_events WHERE match_id=$1 AND status='pending'`, [id])).rows[0].c).toBe(0);
    await sub.quit();
    void redis;
  });
});
