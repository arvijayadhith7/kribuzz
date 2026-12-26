import { Queue, Worker, type JobsOptions } from 'bullmq';
import { createRedis } from '../lib/redis.js';
import { logger } from '../lib/logger.js';
import { metrics } from '../lib/metrics.js';
import { pool } from '../db/pool.js';
import { processCommentary, type CommentaryJob } from '../modules/ai/commentary.js';
import { processSummary } from '../modules/ai/summary.js';

const PREFIX = 'km';
const ATTEMPTS = 3;

let conn: ReturnType<typeof createRedis> | null = null;
const connection = () => (conn ??= createRedis('bullmq-queue', { forBullMQ: true }));

let commentaryQ: Queue | null = null;
let summaryQ: Queue | null = null;
const cq = () => (commentaryQ ??= new Queue('commentary', { connection: connection(), prefix: PREFIX }));
const sq = () => (summaryQ ??= new Queue('summary', { connection: connection(), prefix: PREFIX }));

const baseOpts: JobsOptions = {
  attempts: ATTEMPTS,
  backoff: { type: 'exponential', delay: 400 },
  removeOnComplete: { age: 3600, count: 2000 },
  removeOnFail: true, // the DB reconciler re-enqueues anything that still lacks commentary
};

// jobId makes enqueueing idempotent (one job per ball). BullMQ custom ids must not contain ':'.
export const enqueueCommentary = (matchId: string, seq: number) =>
  cq().add('commentary', { matchId, seq } satisfies CommentaryJob, { ...baseOpts, jobId: `c-${matchId}-${seq}` });
export const enqueueSummary = (matchId: string, inningsId: string, dataVersion: number) =>
  sq().add('summary', { matchId, inningsId, dataVersion }, { ...baseOpts, jobId: `s-${inningsId}-${dataVersion}` });

export function startWorkers() {
  const wconn = createRedis('bullmq-worker', { forBullMQ: true });
  const cw = new Worker<CommentaryJob>(
    'commentary',
    async (job) => { await processCommentary(job.data, job.attemptsMade + 1, ATTEMPTS); },
    { connection: wconn, prefix: PREFIX, concurrency: 5 },
  );
  const sw = new Worker('summary', async (job) => { await processSummary(job.data); }, { connection: wconn, prefix: PREFIX, concurrency: 2 });
  for (const w of [cw, sw]) {
    w.on('failed', (job, err) => {
      metrics.aiJobFailures += 1;
      logger.warn({ queue: w.name, jobId: job?.id, attempt: job?.attemptsMade, err: err.message }, 'job failed');
    });
    w.on('error', (err) => logger.warn({ err: err.message }, 'worker error'));
  }

  // Reconciler: guarantees "every ball has commentary" even if an enqueue was lost (Redis blip, crash before enqueue).
  const timer = setInterval(async () => {
    try {
      const r = await pool.query(
        `SELECT b.match_id, b.seq FROM balls b
         LEFT JOIN commentary c ON c.match_id=b.match_id AND c.ball_seq=b.seq
         WHERE c.id IS NULL AND b.created_at < now() - interval '3 seconds' AND b.created_at > now() - interval '1 hour'
         ORDER BY b.seq LIMIT 50`,
      );
      for (const x of r.rows) await enqueueCommentary(x.match_id, x.seq).catch(() => {});
      // Same for innings summaries
      const s = await pool.query(
        `SELECT i.match_id, i.id, COALESCE(MAX(b.seq),0) AS v FROM innings i
         JOIN balls b ON b.innings_id=i.id
         LEFT JOIN innings_summaries s ON s.innings_id=i.id
         WHERE i.status='completed' AND s.id IS NULL AND i.created_at > now() - interval '1 hour'
         GROUP BY i.id, i.match_id LIMIT 10`,
      );
      for (const x of s.rows) await enqueueSummary(x.match_id, x.id, x.v).catch(() => {});
    } catch { /* next tick */ }
  }, 5000);

  return {
    async close() {
      clearInterval(timer);
      await Promise.all([cw.close(), sw.close()]).catch(() => {});
      await wconn.quit().catch(() => {});
    },
  };
}

export async function closeQueues() {
  await Promise.all([commentaryQ?.close(), summaryQ?.close()]).catch(() => {});
  commentaryQ = summaryQ = null;
  if (conn) { await conn.quit().catch(() => {}); conn = null; }
}
