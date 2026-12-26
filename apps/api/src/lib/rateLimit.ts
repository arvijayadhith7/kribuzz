import { redis } from './redis.js';
import { logger } from './logger.js';

// Sliding-window limiter implemented atomically in Redis so it is shared across API instances.
const LUA = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
local n = redis.call('ZCARD', KEYS[1])
if n >= limit then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return {0, tonumber(oldest[2]) + window - now}
end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return {1, 0}
`;

export interface LimitResult { allowed: boolean; retryAfterMs: number }

const local = new Map<string, number[]>(); // degraded fallback if Redis is unreachable (per instance only)
let counter = 0;

export async function slidingWindow(key: string, limit: number, windowMs: number): Promise<LimitResult> {
  try {
    const res = (await redis().eval(LUA, 1, `rl:${key}`, windowMs, limit, `${Date.now()}-${process.pid}-${counter++}`)) as [number, number];
    return { allowed: res[0] === 1, retryAfterMs: Math.max(0, res[1]) };
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'redis rate limiter unavailable; using per-instance fallback');
    const now = Date.now();
    const arr = (local.get(key) ?? []).filter((t) => t > now - windowMs);
    if (arr.length >= limit) { local.set(key, arr); return { allowed: false, retryAfterMs: arr[0] + windowMs - now }; }
    arr.push(now);
    local.set(key, arr);
    return { allowed: true, retryAfterMs: 0 };
  }
}
