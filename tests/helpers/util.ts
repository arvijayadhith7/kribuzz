import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { pool } from '../../apps/api/src/db/pool.js';
import { createApp } from '../../apps/api/src/app.js';
import { initMatchInnings } from '../../apps/api/src/engine/commit.js';
import { Hub } from '../../apps/api/src/websocket/hub.js';

/** A fresh match (own id, copy of the demo roster) so test files never share ball sequences. */
export async function createMatch(id = `t-${randomUUID().slice(0, 8)}`, maxOvers = 5) {
  await pool.query('INSERT INTO matches (id, team_a, team_b, max_overs) SELECT $1, team_a, team_b, $2 FROM matches WHERE id=$3', [id, maxOvers, 'demo']);
  await pool.query(
    'INSERT INTO match_players (match_id, player_id, team, batting_order, is_bowler) SELECT $1, player_id, team, batting_order, is_bowler FROM match_players WHERE match_id=$2',
    [id, 'demo'],
  );
  await initMatchInnings(id);
  return id;
}

export const app = createApp();

export async function signup(name = 'Tester') {
  const email = `${randomUUID().slice(0, 8)}@test.io`;
  const r = await request(app).post('/api/auth/signup').send({ email, password: 'password123', name });
  return { email, token: r.body.token as string, user: r.body.user as { id: string; role: string; name: string } };
}

export async function adminToken() {
  const r = await request(app).post('/api/auth/login').send({ email: 'admin@krikbuzz.live', password: 'admin12345' });
  return r.body.token as string;
}

export const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

export async function startRealtime(): Promise<{ server: Server; hub: Hub; port: number; close: () => Promise<void> }> {
  const server = createServer(app);
  const hub = new Hub(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { server, hub, port, close: async () => { await hub.close(); await new Promise((r) => server.close(r)); } };
}

export interface WsClient { ws: WebSocket; msgs: any[]; waitFor: (pred: (m: any) => boolean, ms?: number) => Promise<any>; close: () => void }
export function connectWs(port: number, matchId: string, since?: number): Promise<WsClient> {
  return new Promise((resolve, reject) => {
    const url = `ws://127.0.0.1:${port}/ws?matchId=${matchId}${since !== undefined ? `&since=${since}` : ''}`;
    const ws = new WebSocket(url);
    const msgs: any[] = [];
    const waiters: Array<{ pred: (m: any) => boolean; res: (m: any) => void }> = [];
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      m.__at = Date.now();
      msgs.push(m);
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].pred(m)) waiters.splice(i, 1)[0].res(m);
    });
    const client: WsClient = {
      ws, msgs,
      waitFor: (pred, ms = 5000) => new Promise((res, rej) => {
        const hit = msgs.find(pred);
        if (hit) return res(hit);
        const t = setTimeout(() => rej(new Error('waitFor timeout')), ms);
        waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
      }),
      close: () => ws.close(),
    };
    ws.on('open', () => resolve(client));
    ws.on('error', reject);
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
