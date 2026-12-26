import type { PoolClient } from 'pg';
import { EventEmitter } from 'node:events';
import { bucketForRuns, formatOvers, predictionPoints, type Bucket, type LeaderboardRow } from '@krikbuzz/shared';
import { pool, tx } from '../db/pool.js';
import { metrics } from '../lib/metrics.js';
import { applyDelivery, type Delivery, type InningsState } from './scoring.js';
import { generateDelivery, type Rng } from './generator.js';
import { ballMessage, ballRowToDTO, BALL_SELECT, type BallDbRow } from './dto.js';
import { getNames, getTeamRoster } from './roster.js';

export class LeaseLostError extends Error {
  constructor() { super('simulator lease lost'); }
}

export interface CommitResult {
  matchId: string;
  seq: number;
  inningsId: string;
  inningsNumber: number;
  overCompleted: boolean;
  inningsEnded: boolean;
  cycleCompleted: boolean;
  wicket: boolean;
  dataVersion: number; // seq of the last ball of the innings (summary cache key)
}

/** Post-commit hooks (outbox kick, commentary enqueue, summary enqueue). Never inside the transaction. */
export const commitEvents = new EventEmitter();

type Emit = (type: string, payload: Record<string, unknown>, seq?: number | null) => Promise<void>;

function makeEmit(c: PoolClient, matchId: string): Emit {
  return async (type, payload, seq = null) => {
    await c.query('INSERT INTO outbox_events (match_id, type, seq, payload) VALUES ($1,$2,$3,$4)', [matchId, type, seq, JSON.stringify(payload)]);
  };
}

export interface MatchRow {
  id: string; team_a: string; team_b: string; status: string; latest_seq: number;
  current_innings: number; cycle: number; max_overs: number; sim_paused: boolean; sim_interval_ms: number | null; result: string | null;
}

export function battingTeams(m: Pick<MatchRow, 'team_a' | 'team_b' | 'cycle'>, inningsNumber: number) {
  const firstBat = m.cycle % 2 === 1 ? m.team_a : m.team_b;
  const firstBowl = firstBat === m.team_a ? m.team_b : m.team_a;
  return inningsNumber === 1 ? { batting: firstBat, bowling: firstBowl } : { batting: firstBowl, bowling: firstBat };
}

async function createInnings(c: PoolClient, m: MatchRow, cycle: number, number: number, target: number | null) {
  const { batting, bowling } = battingTeams({ team_a: m.team_a, team_b: m.team_b, cycle }, number);
  const roster = await getTeamRoster(c, m.id, batting);
  const r = await c.query(
    `INSERT INTO innings (match_id, cycle, number, batting_team, bowling_team, target, striker_id, non_striker_id, next_batter_pos)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,2) RETURNING *`,
    [m.id, cycle, number, batting, bowling, target, roster.battingOrder[0], roster.battingOrder[1]],
  );
  return r.rows[0];
}

async function topLeaderboard(c: PoolClient, matchId: string, limit = 20): Promise<LeaderboardRow[]> {
  const r = await c.query(
    `SELECT l.user_id, u.name, l.points, l.correct, l.scored
     FROM leaderboard l JOIN users u ON u.id = l.user_id
     WHERE l.match_id=$1 ORDER BY l.points DESC, l.correct DESC, l.updated_at ASC LIMIT $2`,
    [matchId, limit],
  );
  return r.rows.map((x, i) => ({ rank: i + 1, userId: x.user_id, name: x.name, points: x.points, correct: x.correct, scored: x.scored }));
}

/** Score every locked prediction for an over exactly once (guarded by status='locked' under row locks). */
async function scoreOver(c: PoolClient, emit: Emit, matchId: string, innings: { id: string; number: number }, over: number) {
  const sum = await c.query('SELECT COALESCE(SUM(runs + extras),0)::int AS total FROM balls WHERE innings_id=$1 AND over=$2', [innings.id, over]);
  const actualRuns: number = sum.rows[0].total;
  const preds = await c.query(
    `SELECT id, user_id, bucket FROM predictions WHERE innings_id=$1 AND over=$2 AND status='locked' FOR UPDATE`,
    [innings.id, over],
  );
  if (preds.rowCount) {
    const ids: string[] = [], pts: number[] = [], users: string[] = [], correct: number[] = [];
    for (const p of preds.rows) {
      const points = predictionPoints(p.bucket as Bucket, actualRuns);
      ids.push(p.id); pts.push(points); users.push(p.user_id); correct.push(points === 10 ? 1 : 0);
    }
    await c.query(
      `UPDATE predictions p SET status='scored', points=v.points, actual_runs=$3, scored_at=now()
       FROM unnest($1::uuid[], $2::int[]) AS v(id, points) WHERE p.id=v.id AND p.status='locked'`,
      [ids, pts, actualRuns],
    );
    await c.query(
      `INSERT INTO leaderboard (match_id, user_id, points, correct, scored)
       SELECT $1, v.user_id, v.points, v.correct, 1 FROM unnest($2::uuid[], $3::int[], $4::int[]) AS v(user_id, points, correct)
       ON CONFLICT (match_id, user_id) DO UPDATE SET
         points = leaderboard.points + EXCLUDED.points,
         correct = leaderboard.correct + EXCLUDED.correct,
         scored = leaderboard.scored + 1,
         updated_at = now()`,
      [matchId, users, pts, correct],
    );
  }
  await emit('over_result', { type: 'over_result', matchId, inningsId: innings.id, innings: innings.number, over, actualRuns, bucket: bucketForRuns(actualRuns) });
  if (preds.rowCount) await emit('leaderboard', { type: 'leaderboard', matchId, top: await topLeaderboard(c, matchId) });
}

function matchResult(m: MatchRow, first: { batting_team: string; runs: number }, second: { batting_team: string; runs: number; wickets: number }) {
  if (second.runs > first.runs) return `${second.batting_team} won by ${10 - second.wickets} wickets`;
  if (second.runs === first.runs) return 'Match tied';
  return `${first.batting_team} won by ${first.runs - second.runs} runs`;
}

/** Guarantees the match always has its current innings row (so predictions work before the first ball). Idempotent. */
export async function initMatchInnings(matchId: string): Promise<void> {
  await tx(async (c) => {
    const m: MatchRow | undefined = (await c.query('SELECT * FROM matches WHERE id=$1 FOR UPDATE', [matchId])).rows[0];
    if (!m) throw new Error(`match ${matchId} not found`);
    const have = await c.query('SELECT 1 FROM innings WHERE match_id=$1 AND cycle=$2 AND number=$3', [matchId, m.cycle, m.current_innings]);
    if (!have.rowCount) await createInnings(c, m, m.cycle, m.current_innings, null);
  });
}

export interface CommitOptions {
  /** Fencing: the commit is rejected unless this owner still holds the lease with this token. */
  fence?: { owner: string; fence: number };
  delivery?: Delivery;
  rng?: Rng;
}

export async function commitNextBall(matchId: string, opts: CommitOptions = {}): Promise<CommitResult> {
  const names = await getNames();
  const result = await tx(async (c) => {
    const mr = await c.query('SELECT * FROM matches WHERE id=$1 FOR UPDATE', [matchId]);
    const m: MatchRow | undefined = mr.rows[0];
    if (!m) throw new Error(`match ${matchId} not found`);

    if (opts.fence) {
      const l = await c.query(
        'SELECT 1 FROM simulator_leases WHERE match_id=$1 AND owner=$2 AND fence=$3 AND expires_at > now()',
        [matchId, opts.fence.owner, opts.fence.fence],
      );
      if (!l.rowCount) throw new LeaseLostError();
    }

    const emit = makeEmit(c, matchId);
    let ir = await c.query('SELECT * FROM innings WHERE match_id=$1 AND cycle=$2 AND number=$3 FOR UPDATE', [matchId, m.cycle, m.current_innings]);
    let inn = ir.rows[0] ?? (await createInnings(c, m, m.cycle, m.current_innings, null));

    const roster = await getTeamRoster(c, matchId, inn.batting_team);
    const bowlRoster = await getTeamRoster(c, matchId, inn.bowling_team);
    const state: InningsState = {
      runs: inn.runs, wickets: inn.wickets, legalBalls: inn.legal_balls, maxOvers: m.max_overs, target: inn.target,
      strikerId: inn.striker_id, nonStrikerId: inn.non_striker_id, nextBatterPos: inn.next_batter_pos,
      battingOrder: roster.battingOrder, bowlers: bowlRoster.bowlers, lastOverStarted: inn.last_over_started,
    };

    const delivery = opts.delivery ?? generateDelivery(opts.rng ?? Math.random);
    const res = applyDelivery(state, delivery);
    const b = res.ball;
    const seq = m.latest_seq + 1;

    const ins = await c.query(
      `INSERT INTO balls (match_id, seq, innings_id, cycle, over, ball_in_over, batter_id, non_striker_id, bowler_id,
         runs, extras, extra_type, wicket, wicket_type, dismissed_id, legal, score_runs, score_wickets, score_legal_balls)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING created_at`,
      [matchId, seq, inn.id, m.cycle, b.over, b.ballInOver, b.batterId, b.nonStrikerId, b.bowlerId, b.runs, b.extras, b.extraType,
        b.wicket, b.wicketType, b.dismissedId, b.legal, b.scoreRuns, b.scoreWickets, b.scoreLegalBalls],
    );

    const row: BallDbRow = {
      match_id: matchId, seq, innings_id: inn.id, innings_number: inn.number, cycle: m.cycle, over: b.over, ball_in_over: b.ballInOver,
      batter_id: b.batterId, non_striker_id: b.nonStrikerId, bowler_id: b.bowlerId, runs: b.runs, extras: b.extras, extra_type: b.extraType,
      wicket: b.wicket, wicket_type: b.wicketType, dismissed_id: b.dismissedId, legal: b.legal,
      score_runs: b.scoreRuns, score_wickets: b.scoreWickets, score_legal_balls: b.scoreLegalBalls, created_at: ins.rows[0].created_at,
    };
    const dto = ballRowToDTO(row, names);

    const s = res.state;
    await c.query(
      `UPDATE innings SET runs=$2, wickets=$3, legal_balls=$4, striker_id=$5, non_striker_id=$6, next_batter_pos=$7,
         last_over_started=$8, status=$9 WHERE id=$1`,
      [inn.id, s.runs, s.wickets, s.legalBalls, s.strikerId, s.nonStrikerId, s.nextBatterPos, s.lastOverStarted, res.inningsComplete ? 'completed' : 'in_progress'],
    );
    await c.query('UPDATE matches SET latest_seq=$2, updated_at=now() WHERE id=$1', [matchId, seq]);

    // 1) ball event (the only event type that carries / advances the ball sequence)
    await emit('ball', ballMessage(dto), seq);
    if (b.wicket) {
      const out = names.get(b.dismissedId!) ?? 'Batter';
      const how = b.wicketType === 'run out' ? 'run out' : `${b.wicketType} b ${names.get(b.bowlerId)}`;
      await emit('wicket', { type: 'wicket', matchId, ballSeq: seq, text: `WICKET! ${out} ${how}. ${b.scoreRuns}/${b.scoreWickets} after ${formatOvers(b.scoreLegalBalls)} overs` });
    }

    // 2) prediction lock: the first delivery of an over locks that over, in the same transaction as the ball
    if (res.overStarted) {
      await c.query(
        `UPDATE predictions SET status='locked', locked_at=now() WHERE innings_id=$1 AND over=$2 AND status='open'`,
        [inn.id, b.over],
      );
    }

    // 3) score the over once it completes (or when the innings ends mid-over)
    if (res.overCompleted || res.inningsComplete) {
      await scoreOver(c, emit, matchId, { id: inn.id, number: inn.number }, b.over);
    }

    let cycleCompleted = false;
    if (res.inningsComplete) {
      // Predictions for overs that will never be bowled are void, not lost.
      await c.query(`UPDATE predictions SET status='void', scored_at=now() WHERE innings_id=$1 AND status IN ('open','locked')`, [inn.id]);
      await emit('innings_end', { type: 'innings_end', matchId, innings: inn.number, runs: s.runs, wickets: s.wickets, overs: formatOvers(s.legalBalls) });

      if (inn.number === 1) {
        await createInnings(c, m, m.cycle, 2, s.runs + 1);
        await c.query('UPDATE matches SET current_innings=2 WHERE id=$1', [matchId]);
        await emit('match_status', { type: 'match_status', matchId, status: 'innings_break', cycle: m.cycle, note: `Target ${s.runs + 1}` });
      } else {
        const first = (await c.query('SELECT batting_team, runs FROM innings WHERE match_id=$1 AND cycle=$2 AND number=1', [matchId, m.cycle])).rows[0];
        const result = matchResult(m, first, { batting_team: inn.batting_team, runs: s.runs, wickets: s.wickets });
        cycleCompleted = true;
        const next = m.cycle + 1;
        await c.query('UPDATE matches SET cycle=$2, current_innings=1, result=$3 WHERE id=$1', [matchId, next, result]);
        await createInnings(c, { ...m, cycle: next }, next, 1, null);
        await emit('match_status', { type: 'match_status', matchId, status: 'cycle_complete', cycle: next, result, note: 'New match starting' });
      }
    }

    metrics.ballsCommitted += 1;
    return {
      matchId, seq, inningsId: inn.id as string, inningsNumber: inn.number as number,
      overCompleted: res.overCompleted, inningsEnded: res.inningsComplete, cycleCompleted, wicket: b.wicket, dataVersion: seq,
    } satisfies CommitResult;
  });
  commitEvents.emit('committed', result);
  return result;
}

/** Admin reset: closes the running cycle and starts a fresh one. The ball sequence keeps counting. */
export async function resetMatch(matchId: string): Promise<{ cycle: number }> {
  return tx(async (c) => {
    const m: MatchRow | undefined = (await c.query('SELECT * FROM matches WHERE id=$1 FOR UPDATE', [matchId])).rows[0];
    if (!m) throw new Error('match not found');
    await c.query(`UPDATE innings SET status='completed' WHERE match_id=$1 AND cycle=$2`, [matchId, m.cycle]);
    await c.query(`UPDATE predictions SET status='void', scored_at=now() WHERE match_id=$1 AND status IN ('open','locked')`, [matchId]);
    const next = m.cycle + 1;
    await c.query('UPDATE matches SET cycle=$2, current_innings=1, result=NULL, updated_at=now() WHERE id=$1', [matchId, next]);
    await createInnings(c, { ...m, cycle: next }, next, 1, null);
    await makeEmit(c, matchId)('match_status', { type: 'match_status', matchId, status: 'reset', cycle: next, note: 'Match reset by admin' });
    return { cycle: next };
  });
}

export async function fetchBallRows(matchId: string, afterSeq: number, upToSeq: number | null, limit: number): Promise<BallDbRow[]> {
  const r = await pool.query(
    `${BALL_SELECT} WHERE b.match_id=$1 AND b.seq > $2 ${upToSeq !== null ? 'AND b.seq <= $4' : ''} ORDER BY b.seq ASC LIMIT $3`,
    upToSeq !== null ? [matchId, afterSeq, limit, upToSeq] : [matchId, afterSeq, limit],
  );
  return r.rows;
}
