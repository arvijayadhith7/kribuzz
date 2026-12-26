import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from './logger.js';

export function createRedis(name: string, opts: { forBullMQ?: boolean } = {}): Redis {
  const r = new Redis(env.REDIS_URL, {
    lazyConnect: false,
    maxRetriesPerRequest: opts.forBullMQ ? null : 3,
    enableReadyCheck: true,
    retryStrategy: (n) => Math.min(n * 200, 3000),
  });
  r.on('error', (err) => logger.warn({ name, err: err.message }, 'redis error'));
  return r;
}

let _main: Redis | null = null;
/** General purpose connection (publish, rate limiting). */
export function redis(): Redis {
  return (_main ??= createRedis('main'));
}

export const channelFor = (matchId: string) => `km:m:${matchId}`;
export const CHANNEL_PATTERN = 'km:m:*';

export async function closeRedis() {
  if (_main) { await _main.quit().catch(() => {}); _main = null; }
}
