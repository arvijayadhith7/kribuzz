import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { commitEvents, type CommitResult } from './engine/commit.js';
import { OutboxPublisher } from './engine/outbox.js';
import { Simulator } from './engine/simulator.js';
import { enqueueCommentary, enqueueSummary, startWorkers, closeQueues } from './jobs/queues.js';

export const outbox = new OutboxPublisher();

let hooked = false;
/** After a ball commits: push the outbox immediately (sub-second fan-out) and enqueue AI jobs. Never inside the transaction. */
export function registerCommitHooks() {
  if (hooked) return;
  hooked = true;
  commitEvents.on('committed', (r: CommitResult) => {
    void outbox.kick();
    enqueueCommentary(r.matchId, r.seq).catch((err) => logger.warn({ err: err.message, seq: r.seq }, 'commentary enqueue failed; reconciler will retry'));
    if (r.inningsEnded) enqueueSummary(r.matchId, r.inningsId, r.dataVersion).catch((err) => logger.warn({ err: err.message }, 'summary enqueue failed; reconciler will retry'));
  });
}

export interface Background { stop(): Promise<void>; simulator: Simulator | null }

/** Outbox publisher + simulator + job workers. Runs inside the API process (EMBED_WORKERS) or in apps/worker. */
export async function startBackground(opts: { simulator?: boolean } = {}): Promise<Background> {
  registerCommitHooks();
  outbox.start(200);
  const workers = startWorkers();
  let simulator: Simulator | null = null;
  if (opts.simulator ?? env.SIMULATOR_ENABLED) {
    simulator = new Simulator();
    await simulator.start();
  }
  return {
    simulator,
    async stop() {
      outbox.stop();
      await simulator?.stop();
      await workers.close();
      await closeQueues();
    },
  };
}
