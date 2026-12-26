import { Router } from 'express';
import { predictionSchema } from '@krikbuzz/validation';
import { POINTS_ADJACENT, POINTS_EXACT } from '@krikbuzz/shared';
import { pool, tx } from '../../db/pool.js';
import { HttpError, notFound } from '../../lib/errors.js';
import { authenticate, optionalAuth, type AuthedRequest } from '../auth/auth.js';

export const predictionsRouter = Router({ mergeParams: true });

predictionsRouter.post('/predictions', authenticate, async (req: AuthedRequest, res) => {
  const matchId = (req.params as Record<string, string>).id;
  const body = predictionSchema.parse(req.body);
  const user = req.user!;

  const created = await tx(async (c) => {
    const m = (await c.query('SELECT id, cycle, max_overs FROM matches WHERE id=$1', [matchId])).rows[0];
    if (!m) throw notFound('match');
    // Same row lock the ball commit takes: either this prediction lands before the over's first ball (and is locked
    // by that commit), or it sees last_over_started >= over and is rejected. No race, no client-supplied time.
    const inn = (await c.query('SELECT * FROM innings WHERE match_id=$1 AND cycle=$2 AND number=$3 FOR UPDATE', [matchId, m.cycle, body.innings])).rows[0];
    if (!inn) throw new HttpError(409, 'innings_not_available', `innings ${body.innings} is not available for predictions yet`);
    if (inn.status !== 'in_progress') throw new HttpError(409, 'innings_over', 'this innings has finished');
    if (body.over > m.max_overs) throw new HttpError(400, 'over_out_of_range', `over must be between ${inn.last_over_started + 1} and ${m.max_overs}`);
    if (body.over <= inn.last_over_started) throw new HttpError(409, 'over_locked', `over ${body.over} has already started; predictions are locked`);
    try {
      const r = await c.query(
        `INSERT INTO predictions (user_id, match_id, innings_id, innings_number, over, bucket) VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, innings_number, over, bucket, status, created_at`,
        [user.id, matchId, inn.id, body.innings, body.over, body.bucket],
      );
      return r.rows[0];
    } catch (err: any) {
      if (err?.code === '23505') throw new HttpError(409, 'already_predicted', `you already predicted over ${body.over}`);
      throw err;
    }
  });
  res.status(201).json({
    prediction: { id: created.id, innings: created.innings_number, over: created.over, bucket: created.bucket, status: created.status, points: null, createdAt: created.created_at },
  });
});

predictionsRouter.get('/predictions/me', authenticate, async (req: AuthedRequest, res) => {
  const r = await pool.query(
    `SELECT p.id, p.innings_number, p.over, p.bucket, p.status, p.points, p.actual_runs, p.created_at, i.cycle
     FROM predictions p JOIN innings i ON i.id=p.innings_id
     WHERE p.match_id=$1 AND p.user_id=$2 ORDER BY p.created_at DESC LIMIT 60`,
    [(req.params as Record<string, string>).id, req.user!.id],
  );
  res.json({
    rules: { exact: POINTS_EXACT, adjacent: POINTS_ADJACENT },
    predictions: r.rows.map((x) => ({ id: x.id, cycle: x.cycle, innings: x.innings_number, over: x.over, bucket: x.bucket, status: x.status, points: x.points, actualRuns: x.actual_runs, createdAt: x.created_at })),
  });
});

predictionsRouter.get('/leaderboard', optionalAuth, async (req: AuthedRequest, res) => {
  const matchId = (req.params as Record<string, string>).id;
  if (!(await pool.query('SELECT 1 FROM matches WHERE id=$1', [matchId])).rowCount) throw notFound('match');
  const top = await pool.query(
    `SELECT l.user_id, u.name, l.points, l.correct, l.scored FROM leaderboard l JOIN users u ON u.id=l.user_id
     WHERE l.match_id=$1 ORDER BY l.points DESC, l.correct DESC, l.updated_at ASC LIMIT 50`, [matchId]);
  const rows = top.rows.map((x, i) => ({ rank: i + 1, userId: x.user_id, name: x.name, points: x.points, correct: x.correct, scored: x.scored }));
  let me = null;
  if (req.user) {
    const r = await pool.query(
      `SELECT * FROM (SELECT l.user_id, u.name, l.points, l.correct, l.scored,
         RANK() OVER (ORDER BY l.points DESC, l.correct DESC) AS rank
         FROM leaderboard l JOIN users u ON u.id=l.user_id WHERE l.match_id=$1) t WHERE user_id=$2`, [matchId, req.user.id]);
    if (r.rowCount) { const x = r.rows[0]; me = { rank: Number(x.rank), userId: x.user_id, name: x.name, points: x.points, correct: x.correct, scored: x.scored }; }
  }
  res.json({ leaderboard: rows, me });
});
