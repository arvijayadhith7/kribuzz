import { logger } from './lib/logger.js';
import { pool } from './db/pool.js';
import { closeRedis } from './lib/redis.js';
import { migrate } from './db/migrate.js';
import { seed } from './db/seed.js';
import { startBackground } from './background.js';
import { env } from './config/env.js';

// Standalone worker: outbox publisher, AI job workers and (optionally) the single simulator owner.
async function main() {
  await migrate();
  await seed({ quiet: true });
  const bg = await startBackground({ simulator: env.SIMULATOR_ENABLED });
  logger.info({ simulator: env.SIMULATOR_ENABLED }, 'krikbuzz worker running');
  const shutdown = async () => { await bg.stop(); await closeRedis(); await pool.end(); process.exit(0); };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
main().catch((e) => { console.error('fatal worker error', e); process.exit(1); });
