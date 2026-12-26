import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectWs, createMatch, sleep, startRealtime } from '../helpers/util.js';
import { commitNextBall } from '../../apps/api/src/engine/commit.js';
import { mulberry32 } from '../../apps/api/src/engine/generator.js';
import { pool } from '../../apps/api/src/db/pool.js';
import { redis } from '../../apps/api/src/lib/redis.js';
import { publishOutboxBatch } from '../../apps/api/src/engine/outbox.js';

let rt: Awaited<ReturnType<typeof startRealtime>>;
beforeAll(async () => { rt = await startRealtime(); });
afterAll(async () => { await rt.close(); });

const commit = async (id: string, n: number, seed = 1) => {
  const rng = mulberry32(seed);
  for (let i = 0; i < n; i++) await commitNextBall(id, { rng });
};
const ballSeqs = (c: { msgs: any[] }) => c.msgs.filter((m) => m.type === 'ball').map((m) => m.seq);

describe('websocket replay and live delivery', () => {
  it('replays since=N in order BEFORE live balls, then continues live with no gaps or duplicates', async () => {
    const id = await createMatch();
    await commit(id, 10);
    const c = await connectWs(rt.port, id, 5);
    await c.waitFor((m) => m.type === 'replay_done');
    expect(ballSeqs(c)).toEqual([6, 7, 8, 9, 10]);
    expect(c.msgs.find((m) => m.type === 'hello')).toMatchObject({ latestSeq: 10, replayFrom: 6 });
    expect(c.msgs.filter((m) => m.type === 'ball').every((m) => m.replay === true)).toBe(true);
    await commit(id, 3, 9);
    await c.waitFor((m) => m.type === 'ball' && m.seq === 13);
    expect(ballSeqs(c)).toEqual([6, 7, 8, 9, 10, 11, 12, 13]);
    expect(c.msgs.find((m) => m.seq === 11).replay).toBeUndefined();
    c.close();
  });

  it('ball messages carry type, matchId, seq and delivery/score data; non-ball events do not carry a seq', async () => {
    const id = await createMatch();
    const c = await connectWs(rt.port, id);
    await c.waitFor((m) => m.type === 'hello');
    await commit(id, 1);
    const b = await c.waitFor((m) => m.type === 'ball');
    expect(b).toMatchObject({ type: 'ball', matchId: id, seq: 1 });
    expect(b.ball).toMatchObject({ over: 1, legal: expect.any(Boolean), batter: expect.any(String), bowler: expect.any(String) });
    expect(b.score).toMatchObject({ runs: expect.any(Number), wickets: expect.any(Number), overs: expect.any(String) });
    for (const m of c.msgs.filter((x) => x.type !== 'ball')) expect(m.seq).toBeUndefined();
    c.close();
  });

  it('a client that disconnects, misses balls and reconnects with its last seq gets every missed ball in order', async () => {
    const id = await createMatch();
    const c1 = await connectWs(rt.port, id);
    await commit(id, 4);
    await c1.waitFor((m) => m.type === 'ball' && m.seq === 4);
    c1.close();
    await sleep(100);
    await commit(id, 6, 5); // missed while offline
    const c2 = await connectWs(rt.port, id, 4);
    await commit(id, 2, 6); // live while replaying
    await c2.waitFor((m) => m.type === 'ball' && m.seq === 12);
    expect(ballSeqs(c2)).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
    c2.close();
  });

  it('deduplicates and fills gaps when Pub/Sub delivers duplicates, out-of-order or missing messages', async () => {
    const id = await createMatch();
    const c = await connectWs(rt.port, id);
    await c.waitFor((m) => m.type === 'hello');
    // Commit 6 balls but drain the outbox only after tampering: simulate lost + duplicated pub/sub messages.
    await pool.query(`UPDATE outbox_events SET status='published' WHERE status='pending'`);
    const { commitEvents } = await import('../../apps/api/src/engine/commit.js');
    const saved = commitEvents.listeners('committed') as Array<(...a: any[]) => void>;
    commitEvents.removeAllListeners('committed'); // stop the auto-kick so we control publication
    await commit(id, 6);
    for (const l of saved) commitEvents.on('committed', l); // restore the hooks for later tests
    const rows = (await pool.query(`SELECT id, payload FROM outbox_events WHERE match_id=$1 AND type='ball' ORDER BY id`, [id])).rows;
    const pub = (p: any) => redis().publish(`km:m:${id}`, JSON.stringify(p));
    await pub(rows[0].payload); await pub(rows[0].payload);          // seq 1 twice
    await pub(rows[3].payload);                                       // seq 4 arrives before 2,3 (gap)
    await pub(rows[2].payload);                                       // old seq 3 after 4 (duplicate-ish)
    await c.waitFor((m) => m.type === 'ball' && m.seq === 4);
    expect(ballSeqs(c)).toEqual([1, 2, 3, 4]);                        // gap 2,3 filled from PostgreSQL, in order
    // seq 5 and 6 are never published at all: the reconciler recovers them from the database
    await c.waitFor((m) => m.type === 'ball' && m.seq === 6, 6000);
    expect(ballSeqs(c)).toEqual([1, 2, 3, 4, 5, 6]);
    c.close();
    await pool.query(`UPDATE outbox_events SET status='published' WHERE match_id=$1`, [id]);
  }, 15_000);

  it('rejects bad handshakes: missing matchId, bad since, forbidden origin; unknown match closes with 4404', async () => {
    const WebSocket = (await import('ws')).default;
    const tryOpen = (q: string, headers: Record<string, string> = {}) => new Promise<string>((res) => {
      const ws = new WebSocket(`ws://127.0.0.1:${rt.port}/ws${q}`, { headers });
      ws.on('unexpected-response', (_r, resp) => res(`http ${resp.statusCode}`));
      ws.on('close', (code) => res(`close ${code}`));
      ws.on('error', () => {});
    });
    expect(await tryOpen('')).toBe('http 400');
    expect(await tryOpen('?matchId=x&since=-3')).toBe('http 400');
    expect(await tryOpen('?matchId=x&since=abc')).toBe('http 400');
    expect(await tryOpen('?matchId=demo', { Origin: 'https://evil.example' })).toBe('http 403');
    expect(await tryOpen('?matchId=does-not-exist')).toBe('close 4404');
  });

  it('a client ahead of the server (e.g. after a DB reset) is told to resync instead of hanging', async () => {
    const id = await createMatch();
    await commit(id, 3);
    const c = await connectWs(rt.port, id, 500);
    const r = await c.waitFor((m) => m.type === 'resync');
    expect(r).toMatchObject({ reason: 'client_ahead_of_server', latestSeq: 3 });
    c.close();
  });
});

describe('fan-out to 50 clients', () => {
  it('every one of 50 connected clients receives each ball within 1 second of commit', async () => {
    const id = await createMatch();
    const clients = await Promise.all(Array.from({ length: 50 }, () => connectWs(rt.port, id)));
    await Promise.all(clients.map((c) => c.waitFor((m) => m.type === 'hello')));
    const commitTimes: Record<number, number> = {};
    for (let i = 0; i < 12; i++) {
      const r = await commitNextBall(id, { rng: mulberry32(40 + i) });
      commitTimes[r.seq] = Date.now();
      await sleep(80);
    }
    await Promise.all(clients.map((c) => c.waitFor((m) => m.type === 'ball' && m.seq === 12, 4000)));
    let worst = 0;
    for (const c of clients) {
      expect(ballSeqs(c)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
      for (const m of c.msgs.filter((x) => x.type === 'ball')) worst = Math.max(worst, m.__at - commitTimes[m.seq]);
    }
    expect(worst).toBeLessThan(1000);
    console.log(`50 clients x 12 balls: worst commit->receipt ${worst} ms`);
    clients.forEach((c) => c.close());
    void publishOutboxBatch;
  }, 20_000);
});
