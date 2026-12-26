import { pool } from '../../db/pool.js';
import { getNames } from '../../engine/roster.js';
import { buildScorecard, type BallRow, type InningsScorecard } from '../../engine/scorecard.js';

export interface InningsFacts {
  id: string; number: number; battingTeam: string; bowlingTeam: string; status: string; target: number | null;
  maxOvers: number; strikerName: string | null; nonStrikerName: string | null; lastSeq: number;
  scorecard: InningsScorecard;
}
export interface MatchFacts {
  matchId: string; teamA: string; teamB: string; cycle: number; currentInnings: number; result: string | null; maxOvers: number;
  innings: InningsFacts[];
}

/** Everything the AI features may state is derived here, from stored balls only. */
export async function loadMatchFacts(matchId: string, cycle?: number): Promise<MatchFacts | null> {
  const m = (await pool.query('SELECT * FROM matches WHERE id=$1', [matchId])).rows[0];
  if (!m) return null;
  const cyc = cycle ?? m.cycle;
  const names = await getNames();
  const inn = (await pool.query('SELECT * FROM innings WHERE match_id=$1 AND cycle=$2 ORDER BY number', [matchId, cyc])).rows;
  const innings: InningsFacts[] = [];
  for (const i of inn) {
    const balls: BallRow[] = (await pool.query('SELECT * FROM balls WHERE innings_id=$1 ORDER BY seq', [i.id])).rows;
    innings.push({
      id: i.id, number: i.number, battingTeam: i.batting_team, bowlingTeam: i.bowling_team, status: i.status, target: i.target,
      maxOvers: m.max_overs, strikerName: names.get(i.striker_id) ?? null, nonStrikerName: names.get(i.non_striker_id) ?? null,
      lastSeq: balls.length ? balls[balls.length - 1].seq : 0, scorecard: buildScorecard(balls, names),
    });
  }
  return { matchId, teamA: m.team_a, teamB: m.team_b, cycle: cyc, currentInnings: m.current_innings, result: m.result, maxOvers: m.max_overs, innings };
}
