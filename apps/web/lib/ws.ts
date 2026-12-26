'use client';
import type { WsServerMessage } from '@krikbuzz/shared';
import { WS_URL } from './api';

export interface LiveSocketOpts {
  matchId: string;
  getSince: () => number;
  onMessage: (m: WsServerMessage) => void;
  onState: (s: 'live' | 'reconnecting' | 'offline') => void;
  onResync: () => Promise<void>;
}

/**
 * Reconnecting WebSocket. It always reconnects with `since = last applied sequence`, so the server replays
 * anything missed before switching to live events. Exponential backoff with jitter; honours online/offline events.
 */
export class LiveSocket {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private lastActivity = Date.now();
  private closed = false;

  constructor(private o: LiveSocketOpts) {
    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);
    document.addEventListener('visibilitychange', this.onVisible);
  }

  start() {
    this.closed = false;
    this.open();
    this.watchdog = setInterval(() => {
      // the server pings every 20s; if we hear nothing for 45s the connection is dead (e.g. a sleeping phone)
      if (this.ws?.readyState === WebSocket.OPEN) {
        if (Date.now() - this.lastActivity > 45_000) this.ws.close(4000, 'stale');
        else this.ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 15_000);
  }

  private open() {
    if (this.closed) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { this.o.onState('offline'); return; }
    const since = this.o.getSince();
    const ws = new WebSocket(`${WS_URL}/ws?matchId=${encodeURIComponent(this.o.matchId)}&since=${since}`);
    this.ws = ws;
    ws.onopen = () => { this.attempt = 0; this.lastActivity = Date.now(); this.o.onState('live'); };
    ws.onmessage = (ev) => {
      this.lastActivity = Date.now();
      let m: WsServerMessage;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'resync') { void this.o.onResync().then(() => ws.close(4001, 'resynced')); return; }
      if (m.type === 'ball' && m.seq > this.o.getSince() + 1 && !m.replay) { ws.close(4002, 'gap'); return; } // never apply out of order: reconnect and replay
      this.o.onMessage(m);
    };
    ws.onclose = () => { if (ws === this.ws) this.scheduleReconnect(); };
    ws.onerror = () => { /* onclose follows */ };
  }

  private scheduleReconnect() {
    if (this.closed) return;
    this.o.onState(navigator.onLine === false ? 'offline' : 'reconnecting');
    const delay = Math.min(10_000, 500 * 2 ** this.attempt) * (0.7 + Math.random() * 0.6);
    this.attempt += 1;
    this.timer = setTimeout(() => this.open(), delay);
  }

  private onOnline = () => { if (this.timer) clearTimeout(this.timer); this.attempt = 0; this.open(); };
  private onOffline = () => { this.o.onState('offline'); };
  private onVisible = () => { if (!document.hidden && this.ws?.readyState !== WebSocket.OPEN && !this.closed) { if (this.timer) clearTimeout(this.timer); this.open(); } };

  stop() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.watchdog) clearInterval(this.watchdog);
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('offline', this.onOffline);
    document.removeEventListener('visibilitychange', this.onVisible);
    this.ws?.close(1000);
  }
}
