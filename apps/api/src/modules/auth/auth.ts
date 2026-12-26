import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import type { UserDTO } from '@krikbuzz/shared';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { forbidden, unauthorized } from '../../lib/errors.js';

export interface AuthedRequest extends Request { user?: UserDTO }

const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 4);

export const hashPassword = (pw: string) => bcrypt.hash(pw, env.BCRYPT_ROUNDS);
export async function verifyPassword(pw: string, hash: string | null) {
  // Always run a comparison so login timing does not reveal whether an email exists.
  return bcrypt.compare(pw, hash ?? DUMMY_HASH).then((ok) => ok && hash !== null);
}

export function signToken(user: { id: string; role: string }): string {
  return jwt.sign({ sub: user.id, role: user.role }, env.JWT_SECRET, { algorithm: 'HS256', expiresIn: env.JWT_EXPIRES_IN } as jwt.SignOptions);
}

export function toUserDTO(r: { id: string; email: string; name: string; role: string }): UserDTO {
  return { id: r.id, email: r.email, name: r.name, role: r.role as UserDTO['role'] };
}

async function loadUser(token: string): Promise<UserDTO | null> {
  let sub: string;
  try {
    const p = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (typeof p.sub !== 'string') return null;
    sub = p.sub;
  } catch {
    return null;
  }
  // The role claim in the token is NOT trusted: the database is the source of truth, so demotions apply instantly.
  const r = await pool.query('SELECT id, email, name, role FROM users WHERE id=$1', [sub]).catch(() => null);
  return r?.rowCount ? toUserDTO(r.rows[0]) : null;
}

const bearer = (req: Request) => {
  const h = req.headers.authorization;
  return h && h.startsWith('Bearer ') ? h.slice(7).trim() : null;
};

export async function authenticate(req: AuthedRequest, _res: Response, next: NextFunction) {
  const t = bearer(req);
  if (!t) return next(unauthorized());
  const u = await loadUser(t);
  if (!u) return next(unauthorized('invalid or expired token'));
  req.user = u;
  next();
}

export async function optionalAuth(req: AuthedRequest, _res: Response, next: NextFunction) {
  const t = bearer(req);
  if (t) { const u = await loadUser(t); if (u) req.user = u; }
  next();
}

export const requireRole = (role: 'admin') => (req: AuthedRequest, _res: Response, next: NextFunction) => {
  if (!req.user) return next(unauthorized());
  if (req.user.role !== role) return next(forbidden(`${role} role required`));
  next();
};
