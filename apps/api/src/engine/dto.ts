import { formatOvers, runRate, type BallDTO } from '@krikbuzz/shared';

export interface BallDbRow {
  match_id: string;
  seq: number;
  innings_id: string;
  innings_number: number;
  cycle: number;
  over: number;
  ball_in_over: number;
  batter_id: number;
  non_striker_id: number;
  bowler_id: number;
  runs: number;
  extras: number;
  extra_type: 'wide' | 'noball' | null;
  wicket: boolean;
  wicket_type: string | null;
  dismissed_id: number | null;
  legal: boolean;
  score_runs: number;
  score_wickets: number;
  score_legal_balls: number;
  created_at: Date | string;
}

/** The single mapping from a stored ball to the wire format, used for live fan-out AND replay. */
export function ballRowToDTO(r: BallDbRow, names: Map<number, string>): BallDTO {
  const n = (id: number) => names.get(id) ?? `Player ${id}`;
  return {
    matchId: r.match_id,
    seq: r.seq,
    inningsId: r.innings_id,
    innings: r.innings_number,
    cycle: r.cycle,
    over: r.over,
    ballInOver: r.ball_in_over,
    batter: n(r.batter_id),
    nonStriker: n(r.non_striker_id),
    bowler: n(r.bowler_id),
    runs: r.runs,
    extras: r.extras,
    extraType: r.extra_type,
    totalRuns: r.runs + r.extras,
    wicket: r.wicket,
    wicketType: r.wicket_type,
    dismissed: r.dismissed_id === null ? null : n(r.dismissed_id),
    legal: r.legal,
    score: {
      runs: r.score_runs,
      wickets: r.score_wickets,
      legalBalls: r.score_legal_balls,
      overs: formatOvers(r.score_legal_balls),
      runRate: runRate(r.score_runs, r.score_legal_balls),
    },
    createdAt: new Date(r.created_at).toISOString(),
  };
}

export function ballMessage(ball: BallDTO) {
  return { type: 'ball' as const, matchId: ball.matchId, seq: ball.seq, ball, score: ball.score, createdAt: ball.createdAt };
}

export const BALL_SELECT = `
  SELECT b.*, i.number AS innings_number
  FROM balls b JOIN innings i ON i.id = b.innings_id`;
