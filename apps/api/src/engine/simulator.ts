import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { metrics } from '../lib/metrics.js';
import { commitNextBall, LeaseLostError, resetMatch, type CommitResult } from './commit.js';

export const LEASE_TTL_SECONDS = 10;

/**
 * Try to take or renew the simulator lease for a match. A new owner bumps the fencing token; the same
 * owner renewing keeps it. Returns the fencing token, or null if someone else holds a live lease.
 */
export async function acquireLease(matchId: string, owner: string, ttlSeconds = LEASE_TTL_SECONDS): Promise<number | null> {
  const r = await pool.query(
    `INSERT INTO simulator_leases (match_id, owner, fence, expires_at, heartbeat_at)
     VALUES ($1, $2, 1, now() + make_interval(secs => $3), now())
     ON CONFLICT (match_id) DO UPDATE SET
       owner = EXCLUDED.owner,
       fence = CASE WHEN simulator_leases.owner = EXCLUDED.owner THEN simulator_leases.fence ELSE simulator_leases.fence + 1 END,
       expires_at = EXCLUDED.expires_at,
       heartbeat_at = now()
     WHERE simulator_leases.owner = EXCLUDED.owner OR simulator_leases.expires_at < now()
     RETURNING fence`,
    [matchId, owner, ttlSeconds],
  );
  return r.rowCount ? (r.rows[0].fence as number) : null;
}

export async function releaseLease(matchId: string, owner: string) {
  await pool.query(`UPDATE simulator_leases SET expires_at = now() - interval '1 second' WHERE match_id=$1 AND owner=$2`, [matchId, owner]);
}

export function makeOwnerId(): string {
  return env.INSTANCE_ID ?? `${os.hostname()}-${process.pid}-${randomBytes(3).toString('hex')}`;
}

export class Simulator {
  readonly owner = makeOwnerId();
  private timers = new Map<string, NodeJS.Timeout>();
  private stopped = false;
  private rescan: NodeJS.Timeout | null = null;
  private lastBallAt = new Map<string, number>();
  private inflight = new Map<string, boolean>();

  async start() {
    this.stopped = false;
    await this.scan();
    this.rescan = setInterval(() => void this.scan().catch(() => {}), 30_000);
    logger.info({ owner: this.owner, intervalMs: env.BALL_INTERVAL_MS }, 'simulator started');
  }

  async stop() {
    this.stopped = true;
    if (this.rescan) clearInterval(this.rescan);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    const ids = [...this.lastBallAt.keys()];
    await Promise.all(ids.map((id) => releaseLease(id, this.owner).catch(() => {})));
  }

  private async scan() {
    const r = await pool.query('SELECT id FROM matches');
    for (const row of r.rows) {
      if (!this.timers.has(row.id)) {
        this.lastBallAt.set(row.id, 0);
        this.schedule(row.id, 0);
      }
    }
  }

  private schedule(matchId: string, delay: number) {
    if (this.stopped) return;
    this.timers.set(matchId, setTimeout(() => void this.tick(matchId), delay));
  }

  private async tick(matchId: string) {
    let next = 250;
    try {
      if (this.inflight.get(matchId)) return;
      this.inflight.set(matchId, true);
      const fence = await acquireLease(matchId, this.owner);
      if (fence === null) { next = 1000; return; } // someone else is the simulator owner (standby)
      metrics.simulatorHeartbeatAt = Date.now();

      const m = (await pool.query('SELECT sim_paused, sim_interval_ms FROM matches WHERE id=$1', [matchId])).rows[0];
      if (!m || m.sim_paused) return;
      const interval = m.sim_interval_ms ?? env.BALL_INTERVAL_MS;
      const last = this.lastBallAt.get(matchId) ?? 0;
      const due = last + interval - Date.now();
      if (due > 0) { next = Math.min(250, due); return; }

      await commitNextBall(matchId, { fence: { owner: this.owner, fence } });
      const now = Date.now();
      this.lastBallAt.set(matchId, now);
      await pool.query('UPDATE simulator_leases SET last_ball_at=now() WHERE match_id=$1 AND owner=$2', [matchId, this.owner]).catch(() => {});
      next = Math.min(250, interval);
    } catch (err) {
      if (err instanceof LeaseLostError) {
        logger.warn({ matchId }, 'simulator lease lost; standing by');
        next = 1000;
      } else {
        logger.error({ err: (err as Error).message, matchId }, 'simulator tick failed');
        next = 1000;
      }
    } finally {
      this.inflight.set(matchId, false);
      this.schedule(matchId, next);
    }
  }
}

/** Admin controls. Manual balls bypass the lease (the match row lock still serialises them with the generator). */
export async function adminSimulate(matchId: string, input:
  | { action: 'ball' } | { action: 'over' } | { action: 'pause' } | { action: 'resume' }
  | { action: 'speed'; intervalMs: number } | { action: 'reset' }): Promise<Record<string, unknown>> {
  switch (input.action) {
    case 'pause':
      await pool.query('UPDATE matches SET sim_paused=true WHERE id=$1', [matchId]);
      return { paused: true };
    case 'resume':
      await pool.query('UPDATE matches SET sim_paused=false WHERE id=$1', [matchId]);
      return { paused: false };
    case 'speed':
      await pool.query('UPDATE matches SET sim_interval_ms=$2 WHERE id=$1', [matchId, input.intervalMs]);
      return { intervalMs: input.intervalMs };
    case 'reset': {
      const r = await resetMatch(matchId);
      return { reset: true, cycle: r.cycle };
    }
    case 'ball': {
      const r = await commitNextBall(matchId);
      return { seq: r.seq };
    }
    case 'over': {
      let last: CommitResult | undefined;
      let count = 0;
      for (let i = 0; i < 20; i++) {
        last = await commitNextBall(matchId);
        count += 1;
        if (last.overCompleted || last.inningsEnded) break;
      }
      return { seq: last?.seq, balls: count };
    }
  }
}

export async function simulatorStatus(matchId: string) {
  const r = await pool.query(
    `SELECT l.owner, l.fence, l.expires_at, l.heartbeat_at, l.last_ball_at, m.sim_paused, m.sim_interval_ms, m.latest_seq
     FROM matches m LEFT JOIN simulator_leases l ON l.match_id = m.id WHERE m.id=$1`,
    [matchId],
  );
  const x = r.rows[0];
  if (!x) return null;
  const alive = x.expires_at ? new Date(x.expires_at).getTime() > Date.now() : false;
  return {
    enabled: env.SIMULATOR_ENABLED,
    owner: x.owner ?? null,
    fence: x.fence ?? null,
    leaseActive: alive,
    heartbeatAt: x.heartbeat_at ? new Date(x.heartbeat_at).toISOString() : null,
    heartbeatAgeMs: x.heartbeat_at ? Date.now() - new Date(x.heartbeat_at).getTime() : null,
    lastBallAt: x.last_ball_at ? new Date(x.last_ball_at).toISOString() : null,
    paused: x.sim_paused,
    intervalMs: x.sim_interval_ms ?? env.BALL_INTERVAL_MS,
    latestSeq: x.latest_seq,
  };
}
