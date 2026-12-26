import { Router } from 'express';
import { formatOvers, runRate } from '@krikbuzz/shared';
import { simulateSchema, sinceQuerySchema } from '@krikbuzz/validation';
import { pool } from '../../db/pool.js';
import { notFound, badRequest } from '../../lib/errors.js';
import { metrics } from '../../lib/metrics.js';
import { fetchBallRows } from '../../engine/commit.js';
import { ballRowToDTO } from '../../engine/dto.js';
import { getNames } from '../../engine/roster.js';
import { adminSimulate, simulatorStatus } from '../../engine/simulator.js';
import { loadMatchFacts } from '../ai/facts.js';
import { authenticate, requireRole } from '../auth/auth.js';
import { outbox } from '../../background.js';

export const matchesRouter = Router();
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export async function matchSnapshot(row: any) {
  const inn = (await pool.query('SELECT * FROM innings WHERE match_id=$1 AND cycle=$2 AND number=$3', [row.id, row.cycle, row.current_innings])).rows[0];
  const maxBalls = row.max_overs * 6;
  return {
    id: row.id, teamA: row.team_a, teamB: row.team_b, status: row.status, latestSeq: row.latest_seq, cycle: row.cycle,
    currentInnings: row.current_innings, maxOvers: row.max_overs, lastResult: row.result,
    current: inn ? {
      inningsId: inn.id, number: inn.number, battingTeam: inn.batting_team, bowlingTeam: inn.bowling_team, status: inn.status,
      score: { runs: inn.runs, wickets: inn.wickets, legalBalls: inn.legal_balls, overs: formatOvers(inn.legal_balls), runRate: runRate(inn.runs, inn.legal_balls) },
      target: inn.target,
      required: inn.target !== null ? { runs: Math.max(0, inn.target - inn.runs), balls: Math.max(0, maxBalls - inn.legal_balls) } : null,
      nextOver: inn.status === 'in_progress' ? inn.last_over_started + 1 : null, // first over still open for predictions
    } : null,
    simulator: { paused: row.sim_paused, intervalMs: row.sim_interval_ms },
  };
}

matchesRouter.get('/', async (_req, res) => {
  const r = await pool.query('SELECT * FROM matches ORDER BY created_at');
  res.json({ matches: await Promise.all(r.rows.map(matchSnapshot)) });
});

matchesRouter.param('id', (_req, _res, next, id) => (ID.test(id) ? next() : next(badRequest('invalid_match_id'))));

async function requireMatch(id: string) {
  const r = await pool.query('SELECT * FROM matches WHERE id=$1', [id]);
  if (!r.rowCount) throw notFound('match');
  return r.rows[0];
}

matchesRouter.get('/:id', async (req, res) => {
  res.json({ match: await matchSnapshot(await requireMatch(String(req.params.id))) });
});

// Ball history in ascending sequence order. `since` is exclusive: since=125 returns 126, 127, ...
matchesRouter.get('/:id/balls', async (req, res) => {
  const m = await requireMatch(String(req.params.id));
  const q = sinceQuerySchema.parse(req.query);
  const rows = await fetchBallRows(m.id, q.since, null, q.limit + 1);
  const hasMore = rows.length > q.limit;
  const names = await getNames();
  res.json({ balls: rows.slice(0, q.limit).map((r) => ballRowToDTO(r, names)), latestSeq: m.latest_seq, hasMore });
});

matchesRouter.get('/:id/scorecard', async (req, res) => {
  const f = await loadMatchFacts((await requireMatch(String(req.params.id))).id);
  res.json({
    matchId: f!.matchId, cycle: f!.cycle,
    innings: f!.innings.map((i) => ({
      id: i.id, number: i.number, battingTeam: i.battingTeam, bowlingTeam: i.bowlingTeam, status: i.status, target: i.target,
      striker: i.status === 'in_progress' ? i.strikerName : null, nonStriker: i.status === 'in_progress' ? i.nonStrikerName : null,
      ...i.scorecard,
    })),
  });
});

matchesRouter.get('/:id/commentary', async (req, res) => {
  const m = await requireMatch(String(req.params.id));
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? '30'), 10) || 30));
  const r = await pool.query('SELECT ball_seq, text, source, created_at FROM commentary WHERE match_id=$1 ORDER BY ball_seq DESC LIMIT $2', [m.id, limit]);
  res.json({ commentary: r.rows.reverse().map((x) => ({ ballSeq: x.ball_seq, text: x.text, source: x.source, createdAt: x.created_at })) });
});

matchesRouter.get('/:id/summaries', async (req, res) => {
  const m = await requireMatch(String(req.params.id));
  const r = await pool.query(
    `SELECT s.innings_id, s.highlights, s.source, s.created_at, i.number, i.cycle FROM innings_summaries s JOIN innings i ON i.id=s.innings_id
     WHERE s.match_id=$1 ORDER BY s.created_at DESC LIMIT 6`, [m.id]);
  res.json({ summaries: r.rows.map((x) => ({ inningsId: x.innings_id, innings: x.number, cycle: x.cycle, highlights: x.highlights, source: x.source, createdAt: x.created_at })) });
});

// --- admin only ---
matchesRouter.post('/:id/simulate', authenticate, requireRole('admin'), async (req, res) => {
  const m = await requireMatch(String(req.params.id));
  const input = simulateSchema.parse(req.body);
  const result = await adminSimulate(m.id, input);
  void outbox.kick();
  res.json({ ok: true, action: input.action, ...result, simulator: await simulatorStatus(m.id) });
});

matchesRouter.get('/:id/simulator', authenticate, requireRole('admin'), async (req, res) => {
  const m = await requireMatch(String(req.params.id));
  res.json({ simulator: await simulatorStatus(m.id), metrics: metrics.snapshot() });
});
