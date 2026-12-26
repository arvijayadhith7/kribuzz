import { Router } from 'express';
import { loginSchema, signupSchema } from '@krikbuzz/validation';
import { pool } from '../../db/pool.js';
import { HttpError, conflict, unauthorized } from '../../lib/errors.js';
import { slidingWindow } from '../../lib/rateLimit.js';
import { authenticate, hashPassword, signToken, toUserDTO, verifyPassword, type AuthedRequest } from './auth.js';

export const authRouter = Router();

authRouter.post('/signup', async (req, res) => {
  const body = signupSchema.parse(req.body); // unknown keys (e.g. "role") are stripped: signups are always fans
  const hash = await hashPassword(body.password);
  try {
    const r = await pool.query(
      `INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,'fan') RETURNING id, email, name, role`,
      [body.email, body.name, hash],
    );
    const user = toUserDTO(r.rows[0]);
    res.status(201).json({ token: signToken(user), user });
  } catch (err: any) {
    if (err?.code === '23505') throw conflict('email_taken', 'an account with this email already exists');
    throw err;
  }
});

authRouter.post('/login', async (req, res) => {
  const body = loginSchema.parse(req.body);
  const lim = await slidingWindow(`login:${req.ip}:${body.email}`, 10, 60_000);
  if (!lim.allowed) {
    throw new HttpError(429, 'rate_limited', 'too many login attempts, try again shortly', { retryAfterMs: lim.retryAfterMs },
      { 'Retry-After': String(Math.ceil(lim.retryAfterMs / 1000)) });
  }
  const r = await pool.query('SELECT id, email, name, role, password_hash FROM users WHERE lower(email)=lower($1)', [body.email]);
  const row = r.rows[0];
  const ok = await verifyPassword(body.password, row?.password_hash ?? null);
  if (!ok) throw unauthorized('invalid email or password');
  const user = toUserDTO(row);
  res.json({ token: signToken(user), user });
});

authRouter.get('/me', authenticate, (req: AuthedRequest, res) => {
  res.json({ user: req.user });
});
