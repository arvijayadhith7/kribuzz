import express, { type ErrorRequestHandler } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { ZodError } from 'zod';
import { allowedOrigins, env } from './config/env.js';
import { pool } from './db/pool.js';
import { redis } from './lib/redis.js';
import { logger } from './lib/logger.js';
import { metrics } from './lib/metrics.js';
import { HttpError } from './lib/errors.js';
import { authRouter } from './modules/auth/routes.js';
import { authenticate, requireRole } from './modules/auth/auth.js';
import { matchesRouter } from './modules/matches/routes.js';
import { predictionsRouter } from './modules/predictions/routes.js';
import { chatRouter } from './modules/chat/routes.js';
import { registerCommitHooks } from './background.js';

export function createApp() {
  registerCommitHooks(); // admin-triggered balls must fan out even when this process runs no background jobs
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(cors({
    origin: (origin, cb) => cb(null, !origin || allowedOrigins().includes(origin.replace(/\/$/, ''))),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['content-type', 'authorization'],
    exposedHeaders: ['Retry-After'],
    maxAge: 600,
  }));
  app.use(express.json({ limit: '10kb' }));

  // structured request log (never logs bodies, headers or tokens)
  app.use((req, res, next) => {
    const t = process.hrtime.bigint();
    res.on('finish', () => {
      if (req.originalUrl === '/api/health') return;
      logger.info({ method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ms: Number(process.hrtime.bigint() - t) / 1e6 }, 'http');
    });
    next();
  });

  app.get('/api/health', (_req, res) => { res.json({ status: 'ok' }); });
  app.get('/api/health/ready', async (_req, res) => {
    const checks: Record<string, string> = {};
    try { await pool.query('SELECT 1'); checks.database = 'ok'; } catch { checks.database = 'down'; }
    try { await redis().ping(); checks.redis = 'ok'; } catch { checks.redis = 'down'; }
    const ok = Object.values(checks).every((v) => v === 'ok');
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', ...checks });
  });
  app.get('/api/metrics', authenticate, requireRole('admin'), (_req, res) => { res.json(metrics.snapshot()); });

  app.use('/api/auth', authRouter);
  app.use('/api/matches', matchesRouter);
  app.use('/api/matches/:id', predictionsRouter);
  app.use('/api/matches/:id', chatRouter);

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'not_found', 'route not found')));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'validation_error', message: err.issues[0]?.message ?? 'invalid request', details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
      return;
    }
    if (err instanceof HttpError) {
      for (const [k, v] of Object.entries(err.headers)) res.setHeader(k, v);
      res.status(err.status).json({ error: err.code, message: err.message, ...err.extra });
      return;
    }
    if (err?.type === 'entity.parse.failed') { res.status(400).json({ error: 'invalid_json', message: 'request body is not valid JSON' }); return; }
    if (err?.type === 'entity.too.large') { res.status(413).json({ error: 'payload_too_large', message: 'request body too large' }); return; }
    logger.error({ err: err?.message, stack: env.NODE_ENV === 'production' ? undefined : err?.stack }, 'unhandled error');
    res.status(500).json({ error: 'internal_error', message: 'something went wrong' });
  };
  app.use(onError);
  return app;
}
