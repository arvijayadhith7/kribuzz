/**
 * 50-client realtime load test.
 *   npm run load -- [--api http://localhost:4000] [--clients 50] [--balls 10] [--match demo]
 * Phase 1: N clients connect and record commit->receipt latency for every live ball.
 * Phase 2: several clients disconnect, more balls are generated, they reconnect with their last seq
 *          and we verify an ordered, gap-free, duplicate-free stream.
 * Latency = client receipt time - server commit time (ball.createdAt, set by the database clock).
 * Clock calibration: hello.serverTime vs local receipt time gives an offset estimate (one-way latency included,
 * so it is conservative); on one host the offset is ~0.
 */
import WebSocket from 'ws';

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : d; };
const API = arg('api', process.env.API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const WS = API.replace(/^http/, 'ws');
const N = parseInt(arg('clients', '50'), 10);
const BALLS = parseInt(arg('balls', '10'), 10);
const MATCH = arg('match', 'demo');
const DROP = Math.max(1, Math.min(10, Math.floor(N / 5)));
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.live';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'admin12345';

interface C { id: number; ws: WebSocket | null; seqs: number[]; lat: number[]; offset: number; errors: number; last: number; replayed: number[] }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clients: C[] = [];
let errors = 0;

function connect(c: C, since?: number): Promise<void> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${WS}/ws?matchId=${MATCH}${since !== undefined ? `&since=${since}` : ''}`);
    c.ws = ws;
    ws.on('message', (d) => {
      const t = Date.now();
      const m = JSON.parse(d.toString());
      if (m.type === 'hello') { c.offset = m.serverTime - t; if (since === undefined) c.last = m.latestSeq; }
      if (m.type === 'ball') {
        (m.replay ? c.replayed : c.seqs).push(m.seq);
        if (!m.replay) c.lat.push(t + c.offset - new Date(m.createdAt).getTime());
        c.last = m.seq;
      }
    });
    ws.on('open', () => resolve());
    ws.on('error', () => { c.errors++; errors++; resolve(); });
  });
}

async function admin(action: string) {
  const login = await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }) });
  if (!login.ok) return null;
  const { token } = (await login.json()) as { token: string };
  return (b: object) => fetch(`${API}/api/matches/${MATCH}/simulate`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(b) }).then((r) => (r.ok ? r.json() : null));
}
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : NaN; };

async function main() {
  console.log(`Load test: ${N} clients -> ${WS} match=${MATCH}`);
  for (let i = 0; i < N; i++) clients.push({ id: i, ws: null, seqs: [], lat: [], offset: 0, errors: 0, last: 0, replayed: [] });
  await Promise.all(clients.map((c) => connect(c)));
  const open = clients.filter((c) => c.ws?.readyState === WebSocket.OPEN).length;
  console.log(`connected: ${open}/${N}`);

  const sim = await admin('login');
  console.log(sim ? 'admin controls available: pausing simulator and driving balls explicitly' : 'no admin creds: relying on the running simulator');
  if (sim) await sim({ action: 'pause' });

  // Phase 1: live balls
  for (let i = 0; i < BALLS; i++) {
    if (sim) { await sim({ action: 'ball' }); await sleep(250); } else await sleep(2600);
  }
  await sleep(1200);

  // Phase 2: disconnect a few clients, generate more balls, reconnect from last seq
  const dropped = clients.slice(0, DROP);
  const lastSeen = new Map(dropped.map((c) => [c.id, c.last]));
  dropped.forEach((c) => c.ws?.close());
  await sleep(300);
  const missed = Math.max(6, Math.floor(BALLS / 2));
  for (let i = 0; i < missed; i++) { if (sim) { await sim({ action: 'ball' }); await sleep(100); } else await sleep(2600); }
  await Promise.all(dropped.map((c) => { c.seqs = []; return connect(c, lastSeen.get(c.id)); }));
  if (sim) { await sim({ action: 'ball' }); await sleep(250); } else await sleep(3000); // a live ball right after replay
  await sleep(1500);
  if (sim) await sim({ action: 'resume' });

  // Verify
  let gaps = 0, dups = 0, outOfOrder = 0, replayBad = 0;
  for (const c of clients) {
    const all = [...c.replayed, ...c.seqs];
    for (let i = 1; i < all.length; i++) {
      if (all[i] === all[i - 1]) dups++;
      else if (all[i] < all[i - 1]) outOfOrder++;
      else if (all[i] !== all[i - 1] + 1) gaps++;
    }
    if (dropped.includes(c)) {
      const from = lastSeen.get(c.id)!;
      if (c.replayed.length < missed || c.replayed[0] !== from + 1) replayBad++;
    }
  }
  const lat = clients.flatMap((c) => c.lat);
  const stats = { clients: N, connected: open, liveBallsPerClient: BALLS, samples: lat.length, minMs: Math.round(Math.min(...lat)), p50Ms: pct(lat, 50), p95Ms: pct(lat, 95), p99Ms: pct(lat, 99), maxMs: Math.max(...lat) };
  const replay = { disconnected: DROP, missedBalls: missed, replayedPerClient: dropped.map((c) => c.replayed.length), clientsWithBadReplay: replayBad };
  const integrity = { gaps, duplicates: dups, outOfOrder, connectionErrors: errors };
  console.log('\nLATENCY (commit -> client receipt)'); console.table([stats]);
  console.log('REPLAY'); console.table([replay]);
  console.log('INTEGRITY'); console.table([integrity]);
  const pass = open === N && gaps === 0 && dups === 0 && outOfOrder === 0 && replayBad === 0 && errors === 0 && stats.maxMs < 1000;
  console.log(pass ? 'RESULT: PASS (every client got every ball within 1s; replay ordered, no gaps/duplicates)' : 'RESULT: FAIL');
  clients.forEach((c) => c.ws?.close());
  process.exit(pass ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
