import { createServer } from 'node:http';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { pool } from './db/pool.js';
import { closeRedis } from './lib/redis.js';
import { migrate } from './db/migrate.js';
import { seed } from './db/seed.js';
import { createApp } from './app.js';
import { Hub } from './websocket/hub.js';
import { startBackground, type Background } from './background.js';

async function main() {
  await migrate();
  await seed({ quiet: true }); // idempotent: demo match + admin provisioning from env

  const app = createApp();
  const server = createServer(app);
  const hub = new Hub(server);

  let bg: Background | null = null;
  if (env.EMBED_WORKERS) bg = await startBackground();

  server.listen(env.PORT, () => logger.info({ port: env.PORT, embeddedWorkers: env.EMBED_WORKERS, simulator: env.SIMULATOR_ENABLED && env.EMBED_WORKERS }, 'krikbuzz api listening'));

  let closing = false;
  const shutdown = async (sig: string) => {
    if (closing) return;
    closing = true;
    logger.info({ sig }, 'shutting down');
    server.close();
    await hub.close().catch(() => {});
    await bg?.stop().catch(() => {});
    await closeRedis();
    await pool.end().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => { console.error('fatal startup error', err); process.exit(1); });
