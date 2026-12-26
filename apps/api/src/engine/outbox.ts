import { pool } from '../db/pool.js';
import { redis, channelFor } from '../lib/redis.js';
import { logger } from '../lib/logger.js';
import { metrics } from '../lib/metrics.js';

/**
 * Outbox publisher: moves committed events from PostgreSQL to Redis Pub/Sub in strict id order.
 * A transaction-scoped advisory lock means only one publisher batch runs cluster-wide at a time,
 * which preserves ordering. Delivery is at-least-once; consumers dedupe (balls by seq).
 */
const ADVISORY_KEY = 727002;

export async function publishOutboxBatch(limit = 200): Promise<number> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const lock = await c.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [ADVISORY_KEY]);
    if (!lock.rows[0].ok) { await c.query('ROLLBACK'); return 0; }
    const r = await c.query(
      `SELECT id, match_id, payload, created_at FROM outbox_events WHERE status='pending' ORDER BY id ASC LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [limit],
    );
    if (!r.rowCount) { await c.query('COMMIT'); return 0; }
    const pub = redis();
    const pipeline = pub.pipeline();
    for (const e of r.rows) pipeline.publish(channelFor(e.match_id), JSON.stringify(e.payload));
    const results = await pipeline.exec();
    const failed = results?.find(([err]) => err);
    if (failed) throw failed[0];
    const now = Date.now();
    for (const e of r.rows) metrics.recordPublishDelay(now - new Date(e.created_at).getTime());
    await c.query(`UPDATE outbox_events SET status='published', published_at=clock_timestamp() WHERE id = ANY($1::bigint[])`, [r.rows.map((e) => e.id)]);
    await c.query('COMMIT');
    metrics.outboxPublished += r.rowCount!;
    return r.rowCount!;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    metrics.outboxErrors += 1;
    logger.warn({ err: (err as Error).message }, 'outbox publish failed; will retry');
    return 0;
  } finally {
    c.release();
  }
}

export class OutboxPublisher {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;
  private stopped = false;
  private lastCleanup = 0;

  start(pollMs = 200) {
    this.stopped = false;
    this.timer = setInterval(() => void this.kick(), pollMs);
  }
  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }
  /** Request an immediate drain (called right after a ball commits for sub-second delivery). */
  async kick(): Promise<void> {
    if (this.stopped) return;
    if (this.running) { this.again = true; return; }
    this.running = true;
    try {
      do {
        this.again = false;
        let n: number;
        do { n = await publishOutboxBatch(); } while (n === 200);
      } while (this.again && !this.stopped);
      if (Date.now() - this.lastCleanup > 600_000) {
        this.lastCleanup = Date.now();
        await pool.query(`DELETE FROM outbox_events WHERE status='published' AND published_at < now() - interval '1 hour'`).catch(() => {});
      }
    } finally {
      this.running = false;
    }
  }
}
