// Pure scorecard / stats builder derived from stored ball rows. Used by the scorecard endpoint,
// the grounded "Ask the match" feature, commentary and innings summaries (single source of truth).
import { formatOvers, runRate } from '@krikbuzz/shared';

export interface BallRow {
  seq: number;
  innings_id: string;
  over: number;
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
}

export interface BatterLine {
  playerId: number; name: string; runs: number; balls: number; fours: number; sixes: number;
  out: boolean; howOut: string | null; bowler: string | null; strikeRate: number | null;
}
export interface BowlerLine {
  playerId: number; name: string; legalBalls: number; overs: string; maidens: number;
  runs: number; wickets: number; wides: number; noBalls: number; economy: number | null;
}
export interface InningsScorecard {
  batting: BatterLine[];
  bowling: BowlerLine[];
  extras: { wides: number; noBalls: number; total: number };
  total: { runs: number; wickets: number; legalBalls: number; overs: string; runRate: number | null };
  fallOfWickets: Array<{ wicket: number; runs: number; batter: string; over: string }>;
}

export function buildScorecard(balls: BallRow[], names: Map<number, string>): InningsScorecard {
  const name = (id: number) => names.get(id) ?? `Player ${id}`;
  const batters = new Map<number, BatterLine>();
  const bowlers = new Map<number, BowlerLine>();
  const overRuns = new Map<string, number>(); // `${bowler}:${over}` -> runs charged
  const overLegal = new Map<string, number>();
  const fow: InningsScorecard['fallOfWickets'] = [];
  let wides = 0, noBalls = 0;

  const bat = (id: number) => {
    let b = batters.get(id);
    if (!b) {
      b = { playerId: id, name: name(id), runs: 0, balls: 0, fours: 0, sixes: 0, out: false, howOut: null, bowler: null, strikeRate: null };
      batters.set(id, b);
    }
    return b;
  };
  const bowl = (id: number) => {
    let b = bowlers.get(id);
    if (!b) {
      b = { playerId: id, name: name(id), legalBalls: 0, overs: '0.0', maidens: 0, runs: 0, wickets: 0, wides: 0, noBalls: 0, economy: null };
      bowlers.set(id, b);
    }
    return b;
  };

  let last: BallRow | undefined;
  for (const x of balls) {
    last = x;
    const b = bat(x.batter_id);
    bat(x.non_striker_id);
    if (x.extra_type !== 'wide') b.balls += 1; // wides are not faced; no-balls are
    b.runs += x.runs;
    if (x.runs === 4) b.fours += 1;
    if (x.runs === 6) b.sixes += 1;

    const w = bowl(x.bowler_id);
    const charged = x.runs + x.extras; // bowler concedes bat runs + wides + no-balls (no byes/leg-byes modelled)
    w.runs += charged;
    if (x.legal) w.legalBalls += 1;
    if (x.extra_type === 'wide') { w.wides += 1; wides += 1; }
    if (x.extra_type === 'noball') { w.noBalls += 1; noBalls += 1; }
    const key = `${x.bowler_id}:${x.over}`;
    overRuns.set(key, (overRuns.get(key) ?? 0) + charged);
    if (x.legal) overLegal.set(key, (overLegal.get(key) ?? 0) + 1);

    if (x.wicket && x.dismissed_id !== null) {
      const out = bat(x.dismissed_id);
      out.out = true;
      out.howOut = x.wicket_type;
      out.bowler = x.wicket_type === 'run out' ? null : name(x.bowler_id);
      if (x.wicket_type !== 'run out') w.wickets += 1; // run outs are not credited to the bowler
      fow.push({ wicket: x.score_wickets, runs: x.score_runs, batter: out.name, over: formatOvers(x.score_legal_balls) });
    }
  }

  for (const [key, legal] of overLegal) {
    if (legal === 6 && overRuns.get(key) === 0) bowl(Number(key.split(':')[0])).maidens += 1;
  }
  for (const b of batters.values()) b.strikeRate = b.balls ? Math.round((b.runs / b.balls) * 10000) / 100 : null;
  for (const w of bowlers.values()) {
    w.overs = formatOvers(w.legalBalls);
    w.economy = w.legalBalls ? Math.round(((w.runs * 6) / w.legalBalls) * 100) / 100 : null;
  }

  const legalBalls = last?.score_legal_balls ?? 0;
  const runs = last?.score_runs ?? 0;
  return {
    batting: [...batters.values()],
    bowling: [...bowlers.values()],
    extras: { wides, noBalls, total: wides + noBalls },
    total: { runs, wickets: last?.score_wickets ?? 0, legalBalls, overs: formatOvers(legalBalls), runRate: runRate(runs, legalBalls) },
    fallOfWickets: fow,
  };
}
