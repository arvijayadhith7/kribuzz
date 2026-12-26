import { z } from 'zod';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
for (const p of [resolve(here, '../../../../.env'), resolve(here, '../../.env')]) {
  if (existsSync(p)) {
    try { process.loadEnvFile(p); } catch { /* ignore */ }
  }
}

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1).default('postgres://krik:krik@127.0.0.1:5432/krikbuzz'),
  REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379'),
  JWT_SECRET: z.string().min(16).optional(),
  JWT_EXPIRES_IN: z.string().default('7d'),
  PORT: z.coerce.number().int().default(4000),
  FRONTEND_URL: z.string().default('http://localhost:3000'),
  GROQ_API_KEY: z.string().optional().transform((v) => (v && v.trim() ? v.trim() : undefined)),
  GROQ_MODEL: z.string().default('llama-3.1-8b-instant'),
  LLM_TIMEOUT_MS: z.coerce.number().int().default(4000),
  SIMULATOR_ENABLED: bool.default('true'),
  EMBED_WORKERS: bool.default('true'),
  BALL_INTERVAL_MS: z.coerce.number().int().min(100).default(2500),
  MAX_OVERS: z.coerce.number().int().min(1).max(50).default(5),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(14).default(10),
  ADMIN_EMAIL: z.string().default('admin@krikbuzz.live'),
  ADMIN_PASSWORD: z.string().optional(),
  INSTANCE_ID: z.string().optional(),
  LOG_LEVEL: z.string().default('info'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
const e = parsed.data;
if (e.NODE_ENV === 'production' && !e.JWT_SECRET) {
  console.error('JWT_SECRET is required in production');
  process.exit(1);
}

export const env = {
  ...e,
  JWT_SECRET: e.JWT_SECRET ?? 'dev-only-secret-do-not-use-in-production',
};

export function allowedOrigins(): string[] {
  const list = env.FRONTEND_URL.split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
  if (env.NODE_ENV !== 'production') list.push('http://localhost:3000', 'http://127.0.0.1:3000');
  return [...new Set(list)];
}
