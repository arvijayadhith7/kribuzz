import type { Server as HttpServer, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import { pool } from '../db/pool.js';
import { allowedOrigins } from '../config/env.js';
import { createRedis, CHANNEL_PATTERN } from '../lib/redis.js';
import { logger } from '../lib/logger.js';
import { metrics } from '../lib/metrics.js';
import { fetchBallRows } from '../engine/commit.js';
import { ballMessage, ballRowToDTO } from '../engine/dto.js';
import { getNames } from '../engine/roster.js';

const MAX_QUEUE = 1000; // per-client buffered events before we cut the client loose (it can replay)
const MAX_BUFFERED_BYTES = 1_000_000; // socket send buffer before a client counts as slow
const MAX_REPLAY = 5000; // balls replayed in one connect; beyond that the client is told to resync via REST
const PAGE = 500;
const RECONCILE_MS = 1500;
const HEARTBEAT_MS = 20_000;

type Item =
  | { kind: 'catchup' }
  | { kind: 'raw'; raw: string; type: string; seq: number | null }
  | { kind: 'reconcile'; upTo: number };

interface Client {
  ws: WebSocket;
  matchId: string;
  since: number | null;
  lastSent: number; // durable ball high-water mark already delivered to this client
  queue: Item[];
  pumping: boolean;
  closed: boolean;
  alive: boolean;
}

export class Hub {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  private rooms = new Map<string, Set<Client>>();
  private sub = createRedis('ws-subscriber');
  private timers: NodeJS.Timeout[] = [];

  constructor(private http: HttpServer) {
    http.on('upgrade', (req, socket, head) => this.onUpgrade(req, socket, head));
    this.sub.on('pmessage', (_p, channel, message) => this.onPubSub(channel, message));
    this.sub.on('ready', () => { void this.sub.psubscribe(CHANNEL_PATTERN).catch(() => {}); });
    void this.sub.psubscribe(CHANNEL_PATTERN).catch(() => {});
    this.timers.push(setInterval(() => void this.reconcileAll(), RECONCILE_MS));
    this.timers.push(setInterval(() => this.heartbeat(), HEARTBEAT_MS));
  }

  private reject(socket: Duplex, status: number, msg: string) {
    socket.write(`HTTP/1.1 ${status} ${msg}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    let url: URL;
    try { url = new URL(req.url ?? '', 'http://x'); } catch { return this.reject(socket, 400, 'Bad Request'); }
    if (url.pathname !== '/ws') return this.reject(socket, 404, 'Not Found');
    const origin = req.headers.origin;
    if (origin && !allowedOrigins().includes(origin.replace(/\/$/, ''))) return this.reject(socket, 403, 'Forbidden');
    const matchId = url.searchParams.get('matchId');
    if (!matchId || matchId.length > 64) return this.reject(socket, 400, 'matchId required');
    const sinceRaw = url.searchParams.get('since');
    let since: number | null = null;
    if (sinceRaw !== null && sinceRaw !== '') {
      if (!/^\d{1,12}$/.test(sinceRaw)) return this.reject(socket, 400, 'since must be a non-negative integer');
      since = parseInt(sinceRaw, 10);
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnect(ws, matchId, since));
  }

  private onConnect(ws: WebSocket, matchId: string, since: number | null) {
    const client: Client = { ws, matchId, since, lastSent: 0, queue: [], pumping: false, closed: false, alive: true };
    // Subscribe in buffering mode FIRST: from this instant every live event is queued behind the catch-up task.
    let room = this.rooms.get(matchId);
    if (!room) this.rooms.set(matchId, (room = new Set()));
    room.add(client);
    metrics.wsConnections += 1;
    metrics.wsConnectionsTotal += 1;
    client.queue.push({ kind: 'catchup' });
    void this.pump(client);

    ws.on('pong', () => { client.alive = true; });
    ws.on('message', (data) => {
      client.alive = true;
      try {
        const m = JSON.parse(data.toString());
        if (m?.type === 'ping') this.send(client, JSON.stringify({ type: 'pong', t: Date.now() }));
      } catch { /* ignore malformed client frames */ }
    });
    const cleanup = () => {
      if (client.closed) return;
      client.closed = true;
      client.queue.length = 0;
      room!.delete(client);
      if (room!.size === 0) this.rooms.delete(matchId);
      metrics.wsConnections -= 1;
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  }

  private send(c: Client, raw: string): boolean {
    if (c.closed || c.ws.readyState !== WebSocket.OPEN) return false;
    if (c.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.dropSlow(c, 'send buffer full');
      return false;
    }
    c.ws.send(raw);
    return true;
  }

  private dropSlow(c: Client, why: string) {
    if (c.closed) return;
    metrics.wsSlowClientDisconnects += 1;
    logger.warn({ matchId: c.matchId, why }, 'disconnecting slow ws client (it can replay on reconnect)');
    try { c.ws.close(1013, 'slow consumer, reconnect with since'); } catch { /* ignore */ }
    setTimeout(() => { try { c.ws.terminate(); } catch { /* ignore */ } }, 1000).unref();
    c.closed = true;
    c.queue.length = 0;
  }

  private enqueue(c: Client, item: Item) {
    if (c.closed) return;
    if (c.queue.length >= MAX_QUEUE) return this.dropSlow(c, 'event buffer overflow');
    c.queue.push(item);
    if (!c.pumping) void this.pump(c);
  }

  private async pump(c: Client) {
    if (c.pumping) return;
    c.pumping = true;
    try {
      while (c.queue.length && !c.closed) {
        const item = c.queue.shift()!;
        try {
          if (item.kind === 'catchup') await this.catchup(c);
          else if (item.kind === 'raw') await this.deliver(c, item);
          else await this.fill(c, item.upTo);
        } catch (err) {
          logger.warn({ err: (err as Error).message, matchId: c.matchId }, 'ws delivery error; closing so client can replay');
          try { c.ws.close(1011, 'server error'); } catch { /* ignore */ }
          c.closed = true;
        }
      }
    } finally {
      c.pumping = false;
    }
  }

  /** Replay (since, latest], then hand over to live delivery. Runs before any buffered live event is processed. */
  private async catchup(c: Client) {
    const m = await pool.query('SELECT latest_seq FROM matches WHERE id=$1', [c.matchId]);
    if (!m.rowCount) { c.ws.close(4404, 'unknown match'); c.closed = true; return; }
    const latest: number = m.rows[0].latest_seq;
    const now = Date.now();

    if (c.since === null) {
      c.lastSent = latest;
      this.send(c, JSON.stringify({ type: 'hello', matchId: c.matchId, latestSeq: latest, replayFrom: null, serverTime: now }));
      return;
    }
    if (c.since > latest) {
      c.lastSent = latest;
      this.send(c, JSON.stringify({ type: 'hello', matchId: c.matchId, latestSeq: latest, replayFrom: null, serverTime: now }));
      this.send(c, JSON.stringify({ type: 'resync', matchId: c.matchId, reason: 'client_ahead_of_server', latestSeq: latest }));
      return;
    }
    if (latest - c.since > MAX_REPLAY) {
      c.lastSent = latest;
      this.send(c, JSON.stringify({ type: 'hello', matchId: c.matchId, latestSeq: latest, replayFrom: null, serverTime: now }));
      this.send(c, JSON.stringify({ type: 'resync', matchId: c.matchId, reason: 'gap_too_large', latestSeq: latest }));
      return;
    }
    this.send(c, JSON.stringify({ type: 'hello', matchId: c.matchId, latestSeq: latest, replayFrom: c.since + 1, serverTime: now }));
    c.lastSent = c.since;
    await this.replayRange(c, c.since, latest, true);
    this.send(c, JSON.stringify({ type: 'replay_done', matchId: c.matchId, through: latest }));
  }

  private async replayRange(c: Client, afterSeq: number, upTo: number, replay: boolean) {
    const names = await getNames();
    let cursor = afterSeq;
    while (cursor < upTo && !c.closed) {
      const rows = await fetchBallRows(c.matchId, cursor, upTo, PAGE);
      if (!rows.length) break;
      for (const r of rows) {
        const msg = ballMessage(ballRowToDTO(r, names));
        if (!this.send(c, JSON.stringify(replay ? { ...msg, replay: true } : msg))) return;
        c.lastSent = r.seq;
      }
      cursor = rows[rows.length - 1].seq;
      // simple backpressure for large replays
      let guard = 0;
      while (c.ws.bufferedAmount > MAX_BUFFERED_BYTES / 2 && guard++ < 100 && !c.closed) await new Promise((r) => setTimeout(r, 20));
    }
  }

  private async deliver(c: Client, item: Extract<Item, { kind: 'raw' }>) {
    if (item.type !== 'ball' || item.seq === null) {
      this.send(c, item.raw); // non-ball events never touch the ball sequence
      return;
    }
    if (item.seq <= c.lastSent) return; // duplicate (replay overlap or at-least-once outbox)
    if (item.seq > c.lastSent + 1) {
      metrics.replayGapsDetected += 1;
      await this.replayRange(c, c.lastSent, item.seq - 1, false); // fill the hole from PostgreSQL, in order
      metrics.replayGapsFilled += 1;
      if (item.seq <= c.lastSent) return;
    }
    if (this.send(c, item.raw)) c.lastSent = item.seq;
  }

  private async fill(c: Client, upTo: number) {
    if (c.lastSent >= upTo) return;
    metrics.reconcileFills += 1;
    await this.replayRange(c, c.lastSent, upTo, false);
  }

  private onPubSub(channel: string, message: string) {
    const matchId = channel.slice('km:m:'.length);
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;
    let type = 'unknown';
    let seq: number | null = null;
    try {
      const p = JSON.parse(message);
      type = p.type;
      seq = typeof p.seq === 'number' && p.type === 'ball' ? p.seq : null;
    } catch { return; }
    const item: Item = { kind: 'raw', raw: message, type, seq };
    for (const c of room) this.enqueue(c, item);
  }

  /** Pub/Sub is not a durable log: periodically reconcile every room against the database high-water mark. */
  private async reconcileAll() {
    for (const [matchId, room] of this.rooms) {
      if (!room.size) continue;
      try {
        const r = await pool.query('SELECT latest_seq FROM matches WHERE id=$1', [matchId]);
        if (!r.rowCount) continue;
        const upTo: number = r.rows[0].latest_seq;
        for (const c of room) if (c.lastSent < upTo && !c.queue.some((i) => i.kind === 'catchup')) this.enqueue(c, { kind: 'reconcile', upTo });
      } catch { /* transient DB error; next tick */ }
    }
  }

  private heartbeat() {
    for (const room of this.rooms.values()) {
      for (const c of room) {
        if (!c.alive) { try { c.ws.terminate(); } catch { /* ignore */ } continue; }
        c.alive = false;
        try { c.ws.ping(); } catch { /* ignore */ }
      }
    }
  }

  stats() {
    return { rooms: this.rooms.size, clients: [...this.rooms.values()].reduce((n, r) => n + r.size, 0) };
  }

  async close() {
    for (const t of this.timers) clearInterval(t);
    for (const room of this.rooms.values()) for (const c of room) { try { c.ws.close(1001, 'server shutting down'); } catch { /* ignore */ } }
    await new Promise<void>((r) => this.wss.close(() => r()));
    await this.sub.quit().catch(() => {});
  }
}

