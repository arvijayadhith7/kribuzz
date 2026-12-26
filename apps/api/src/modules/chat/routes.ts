import { Router } from 'express';
import { chatSchema, askSchema } from '@krikbuzz/validation';
import type { ChatMessageDTO } from '@krikbuzz/shared';
import { pool, tx } from '../../db/pool.js';
import { HttpError, notFound } from '../../lib/errors.js';
import { metrics } from '../../lib/metrics.js';
import { slidingWindow } from '../../lib/rateLimit.js';
import { authenticate, optionalAuth, type AuthedRequest } from '../auth/auth.js';
import { moderate, ModerationUnavailable } from '../ai/moderation.js';
import { askMatch } from '../ai/ask.js';
import { outbox } from '../../background.js';

export const chatRouter = Router({ mergeParams: true });

export const CHAT_LIMIT = 5;
export const CHAT_WINDOW_MS = 10_000;

chatRouter.post('/chat', authenticate, async (req: AuthedRequest, res) => {
  const matchId = (req.params as Record<string, string>).id;
  const user = req.user!;
  if (!(await pool.query('SELECT 1 FROM matches WHERE id=$1', [matchId])).rowCount) throw notFound('match');

  // 1) shared rate limit: 5 messages / 10 s / user, enforced in Redis so it holds across instances
  const lim = await slidingWindow(`chat:${user.id}`, CHAT_LIMIT, CHAT_WINDOW_MS);
  if (!lim.allowed) {
    const secs = Math.max(1, Math.ceil(lim.retryAfterMs / 1000));
    throw new HttpError(429, 'rate_limited', `slow down: ${CHAT_LIMIT} messages per ${CHAT_WINDOW_MS / 1000} seconds`, { retryAfterMs: lim.retryAfterMs }, { 'Retry-After': String(secs) });
  }

  const body = chatSchema.parse(req.body);

  // 2) moderation BEFORE persistence and broadcast; fail closed when the moderator is unavailable
  let verdict;
  try {
    verdict = await moderate(body.text);
  } catch (err) {
    if (err instanceof ModerationUnavailable) {
      metrics.moderationUnavailable += 1;
      throw new HttpError(503, 'moderation_unavailable', 'chat moderation is temporarily unavailable, please retry', { retryable: true }, { 'Retry-After': '5' });
    }
    throw err;
  }
  if (!verdict.allowed) {
    metrics.moderationRejected += 1;
    throw new HttpError(422, 'message_rejected', 'your message was rejected by moderation', { reason: verdict.reason });
  }

  // 3) persist + outbox event atomically; the publisher fans it out
  const message = await tx(async (c) => {
    const r = await c.query(
      `INSERT INTO chat_messages (match_id, user_id, text, moderation_status) VALUES ($1,$2,$3,'approved') RETURNING id, created_at`,
      [matchId, user.id, body.text],
    );
    const dto: ChatMessageDTO = { id: r.rows[0].id, matchId, text: body.text, createdAt: new Date(r.rows[0].created_at).toISOString(), user: { id: user.id, name: user.name } };
    await c.query('INSERT INTO outbox_events (match_id, type, payload) VALUES ($1,$2,$3)', [matchId, 'chat', JSON.stringify({ type: 'chat', matchId, message: dto })]);
    return dto;
  });
  void outbox.kick();
  res.status(201).json({ message });
});

chatRouter.get('/chat', async (req, res) => {
  const matchId = (req.params as Record<string, string>).id;
  if (!(await pool.query('SELECT 1 FROM matches WHERE id=$1', [matchId])).rowCount) throw notFound('match');
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? '50'), 10) || 50));
  const r = await pool.query(
    `SELECT c.id, c.text, c.created_at, c.user_id, u.name FROM chat_messages c JOIN users u ON u.id=c.user_id
     WHERE c.match_id=$1 AND c.moderation_status='approved' ORDER BY c.created_at DESC, c.id DESC LIMIT $2`, [matchId, limit]);
  res.json({
    messages: r.rows.reverse().map((x): ChatMessageDTO => ({ id: x.id, matchId, text: x.text, createdAt: new Date(x.created_at).toISOString(), user: { id: x.user_id, name: x.name } })),
  });
});

// Grounded Q&A. Public but rate limited (per user, or per IP when anonymous).
chatRouter.post('/ask', optionalAuth, async (req: AuthedRequest, res) => {
  const matchId = (req.params as Record<string, string>).id;
  const body = askSchema.parse(req.body);
  const lim = await slidingWindow(`ask:${req.user?.id ?? req.ip}`, 20, 60_000);
  if (!lim.allowed) {
    throw new HttpError(429, 'rate_limited', 'too many questions, slow down', { retryAfterMs: lim.retryAfterMs }, { 'Retry-After': String(Math.max(1, Math.ceil(lim.retryAfterMs / 1000))) });
  }
  const r = await askMatch(matchId, body.question);
  if (!r) throw notFound('match');
  res.json(r);
});
