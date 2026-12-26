import { describe, expect, it } from 'vitest';
import { bucketForRuns, formatOvers, predictionPoints, runRate } from '@krikbuzz/shared';
import { applyDelivery, isInningsComplete, validateDelivery, type Delivery, type InningsState } from '../../apps/api/src/engine/scoring.js';
import { generateDelivery, mulberry32 } from '../../apps/api/src/engine/generator.js';
import { buildScorecard, type BallRow } from '../../apps/api/src/engine/scorecard.js';

const order = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const fresh = (over: Partial<InningsState> = {}): InningsState => ({
  runs: 0, wickets: 0, legalBalls: 0, maxOvers: 5, target: null, strikerId: 1, nonStrikerId: 2, nextBatterPos: 2,
  battingOrder: order, bowlers: [21, 22, 23, 24, 25], lastOverStarted: 0, ...over,
});
const run = (runs: number, extra: Delivery['extraType'] = null, wicket = false, wicketType?: string): Delivery => ({ runs, extraType: extra, wicket, wicketType });

describe('overs and run rate', () => {
  it('33 legal balls is 5.3 overs, never 5.5', () => {
    expect(formatOvers(33)).toBe('5.3');
    expect(formatOvers(30)).toBe('5.0');
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(1)).toBe('0.1');
  });
  it('run rate = total runs * 6 / legal balls, unavailable with zero legal balls', () => {
    expect(runRate(33, 18)).toBe(11);
    expect(runRate(50, 33)).toBe(9.09);
    expect(runRate(0, 0)).toBeNull();
    expect(runRate(7, 0)).toBeNull();
  });
});

describe('delivery rules', () => {
  it('total runs = batter runs + extras; wide is 1 extra and not legal', () => {
    const r = applyDelivery(fresh(), run(0, 'wide'));
    expect(r.ball).toMatchObject({ runs: 0, extras: 1, totalRuns: 1, legal: false, scoreRuns: 1, scoreLegalBalls: 0, ballInOver: 0 });
  });
  it('no-ball: penalty run plus batter runs, still not a legal delivery', () => {
    const r = applyDelivery(fresh(), run(4, 'noball'));
    expect(r.ball).toMatchObject({ runs: 4, extras: 1, totalRuns: 5, legal: false, scoreRuns: 5, scoreLegalBalls: 0 });
  });
  it('only legal deliveries count toward six-ball overs; illegal ones stay in the same over', () => {
    let s = fresh();
    const seen: number[] = [];
    for (const d of [run(1), run(0, 'wide'), run(0), run(0, 'noball'), run(2), run(0), run(1), run(0)]) {
      const r = applyDelivery(s, d);
      seen.push(r.ball.over);
      s = r.state;
    }
    expect(s.legalBalls).toBe(6);
    expect(seen).toEqual([1, 1, 1, 1, 1, 1, 1, 1]); // eight deliveries, all in over 1; six were legal
  });
  it('the over completes on the sixth LEGAL ball and the next delivery belongs to over 2', () => {
    let s = fresh();
    let last;
    for (let i = 0; i < 6; i++) { last = applyDelivery(s, run(0)); s = last.state; }
    expect(last!.overCompleted).toBe(true);
    expect(last!.ball.ballInOver).toBe(6);
    const next = applyDelivery(s, run(0, 'wide'));
    expect(next.ball.over).toBe(2);
    expect(next.overStarted).toBe(true);
    expect(next.ball.ballInOver).toBe(0);
  });
  it('a wide bowled as the 6th delivery does not complete the over', () => {
    let s = fresh();
    for (let i = 0; i < 5; i++) s = applyDelivery(s, run(0)).state;
    const w = applyDelivery(s, run(0, 'wide'));
    expect(w.overCompleted).toBe(false);
    expect(w.state.legalBalls).toBe(5);
  });
  it('the bowler is fixed within an over and never bowls consecutive overs', () => {
    let s = fresh();
    const bowlers: number[] = [];
    for (let i = 0; i < 12; i++) { const r = applyDelivery(s, run(0)); bowlers.push(r.ball.bowlerId); s = r.state; }
    expect(new Set(bowlers.slice(0, 6)).size).toBe(1);
    expect(new Set(bowlers.slice(6)).size).toBe(1);
    expect(bowlers[0]).not.toBe(bowlers[6]);
  });
  it('rejects impossible deliveries', () => {
    expect(() => validateDelivery(run(5))).toThrow();
    expect(() => validateDelivery(run(2, 'wide'))).toThrow(); // no bat runs on a wide
    expect(() => validateDelivery(run(0, 'noball', true, 'bowled'))).toThrow(); // bowled off a no-ball
    expect(() => validateDelivery(run(0, 'wide', true, 'caught'))).toThrow();
    expect(() => validateDelivery(run(0, 'wide', true, 'stumped'))).not.toThrow();
    expect(() => validateDelivery(run(1, 'noball', true, 'run out'))).not.toThrow();
  });
});

describe('strike and wickets', () => {
  it('odd runs rotate strike; the end of the over swaps again', () => {
    let s = fresh();
    s = applyDelivery(s, run(1)).state;
    expect([s.strikerId, s.nonStrikerId]).toEqual([2, 1]);
    s = applyDelivery(s, run(2)).state;
    expect([s.strikerId, s.nonStrikerId]).toEqual([2, 1]);
    for (let i = 0; i < 4; i++) s = applyDelivery(s, run(0)).state; // completes the over
    expect([s.strikerId, s.nonStrikerId]).toEqual([1, 2]);
  });
  it('a wicket brings in the next batter at the dismissed end and credits the dismissal', () => {
    const r = applyDelivery(fresh(), run(0, null, true, 'bowled'));
    expect(r.ball).toMatchObject({ wicket: true, dismissedId: 1, scoreWickets: 1 });
    expect(r.state.strikerId).toBe(3);
    expect(r.state.nonStrikerId).toBe(2);
    expect(r.state.nextBatterPos).toBe(3);
  });
  it('run out of the non-striker removes the non-striker', () => {
    const r = applyDelivery(fresh(), { runs: 0, extraType: null, wicket: true, wicketType: 'run out', dismissed: 'nonStriker' });
    expect(r.ball.dismissedId).toBe(2);
    expect(r.state.strikerId).toBe(1);
    expect(r.state.nonStrikerId).toBe(3);
  });
  it('a wicket on the last ball of an over: new batter arrives and the ends are swapped', () => {
    let s = fresh();
    for (let i = 0; i < 5; i++) s = applyDelivery(s, run(0)).state;
    const r = applyDelivery(s, run(0, null, true, 'lbw'));
    expect(r.overCompleted).toBe(true);
    expect([r.state.strikerId, r.state.nonStrikerId]).toEqual([2, 3]);
  });
  it('wide-ball stumping is a wicket but not a legal ball', () => {
    const r = applyDelivery(fresh(), run(0, 'wide', true, 'stumped'));
    expect(r.ball).toMatchObject({ wicket: true, legal: false, totalRuns: 1, scoreWickets: 1, scoreLegalBalls: 0 });
  });
});

describe('innings completion', () => {
  it('ends when all out (10 wickets)', () => {
    const r = applyDelivery(fresh({ wickets: 9, nextBatterPos: 11 }), run(0, null, true, 'bowled'));
    expect(r).toMatchObject({ inningsComplete: true, reason: 'all_out' });
  });
  it('ends at the configured over limit, and not before', () => {
    expect(applyDelivery(fresh({ legalBalls: 28 }), run(0)).inningsComplete).toBe(false);
    expect(applyDelivery(fresh({ legalBalls: 29 }), run(0))).toMatchObject({ inningsComplete: true, reason: 'overs_complete' });
  });
  it('an extra on the final ball slot does not end the innings (no legal ball yet)', () => {
    expect(applyDelivery(fresh({ legalBalls: 29 }), run(0, 'wide')).inningsComplete).toBe(false);
  });
  it('a chasing side ends the innings the moment the target is reached', () => {
    const r = applyDelivery(fresh({ runs: 46, legalBalls: 12, target: 51 }), run(4, 'noball'));
    expect(r).toMatchObject({ inningsComplete: true, reason: 'target_reached' });
    expect(isInningsComplete({ runs: 50, wickets: 0, legalBalls: 5, maxOvers: 5, target: 51 })).toBeNull();
  });
});

describe('simulation invariants (property test over many seeded innings)', () => {
  it('keeps totals, legal balls and wickets consistent for 300 innings', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rng = mulberry32(seed);
      let s = fresh();
      let total = 0, legal = 0, wk = 0, n = 0, prevOverStarted = 0;
      for (;;) {
        const r = applyDelivery(s, generateDelivery(rng));
        total += r.ball.totalRuns; legal += r.ball.legal ? 1 : 0; wk += r.ball.wicket ? 1 : 0; n++;
        expect(r.ball.over).toBeGreaterThanOrEqual(prevOverStarted);
        prevOverStarted = r.ball.over;
        expect(r.ball.ballInOver).toBeGreaterThanOrEqual(0);
        expect(r.ball.ballInOver).toBeLessThanOrEqual(6);
        expect(r.state.strikerId).not.toBe(r.state.nonStrikerId);
        s = r.state;
        if (r.inningsComplete) break;
        expect(n).toBeLessThan(400);
      }
      expect(s.runs).toBe(total);
      expect(s.legalBalls).toBe(legal);
      expect(s.wickets).toBe(wk);
      expect(s.legalBalls).toBeLessThanOrEqual(30);
      expect(s.wickets).toBeLessThanOrEqual(10);
    }
  });
});

describe('predictions scoring', () => {
  it('buckets: 0-5, 6-10, 11+', () => {
    expect([0, 5, 6, 10, 11, 36].map(bucketForRuns)).toEqual(['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
  });
  it('10 for the exact bucket, 3 for an adjacent bucket, 0 otherwise', () => {
    expect(predictionPoints('6-10', 8)).toBe(10);
    expect(predictionPoints('0-5', 8)).toBe(3);
    expect(predictionPoints('11+', 8)).toBe(3);
    expect(predictionPoints('11+', 2)).toBe(0);
    expect(predictionPoints('0-5', 14)).toBe(0);
    expect(predictionPoints('6-10', 14)).toBe(3);
  });
});

describe('scorecard', () => {
  const names = new Map([[1, 'A'], [2, 'B'], [21, 'X'], [22, 'Y']]);
  const b = (over: Partial<BallRow>): BallRow => ({
    seq: 1, innings_id: 'i', over: 1, batter_id: 1, non_striker_id: 2, bowler_id: 21, runs: 0, extras: 0, extra_type: null, wicket: false,
    wicket_type: null, dismissed_id: null, legal: true, score_runs: 0, score_wickets: 0, score_legal_balls: 0, ...over,
  });
  it('wides are not faced balls, no-balls are; bowler is charged extras; run outs are not bowler wickets; maidens counted', () => {
    const rows: BallRow[] = [];
    let runs = 0, legal = 0, w = 0;
    const push = (o: Partial<BallRow>) => {
      runs += (o.runs ?? 0) + (o.extras ?? 0); if (o.legal !== false) legal++; if (o.wicket) w++;
      rows.push(b({ seq: rows.length + 1, score_runs: runs, score_legal_balls: legal, score_wickets: w, ...o }));
    };
    for (let i = 0; i < 6; i++) push({ over: 1 }); // a maiden by X
    push({ over: 2, bowler_id: 22, runs: 0, extras: 1, extra_type: 'wide', legal: false });
    push({ over: 2, bowler_id: 22, runs: 4, extras: 1, extra_type: 'noball', legal: false });
    push({ over: 2, bowler_id: 22, runs: 6 });
    push({ over: 2, bowler_id: 22, wicket: true, wicket_type: 'bowled', dismissed_id: 1 });
    push({ over: 2, bowler_id: 22, wicket: true, wicket_type: 'run out', dismissed_id: 2, batter_id: 2, non_striker_id: 1 });
    const sc = buildScorecard(rows, names);
    const a = sc.batting.find((x) => x.name === 'A')!;
    expect(a.balls).toBe(6 + 1 + 1 + 1); // 6 dots + noball + six + bowled; wide not faced
    expect(a.runs).toBe(10);
    expect(a.fours).toBe(1);
    expect(a.sixes).toBe(1);
    const x = sc.bowling.find((q) => q.name === 'X')!;
    expect(x).toMatchObject({ maidens: 1, runs: 0, wickets: 0, overs: '1.0' });
    const y = sc.bowling.find((q) => q.name === 'Y')!;
    expect(y.runs).toBe(1 + 5 + 6);
    expect(y.wickets).toBe(1); // the bowled, not the run out
    expect(sc.extras).toEqual({ wides: 1, noBalls: 1, total: 2 });
    expect(sc.total).toMatchObject({ runs: 12, wickets: 2, legalBalls: 9, overs: '1.3' });
    expect(sc.fallOfWickets).toHaveLength(2);
  });
  it('empty innings has unavailable run rate', () => {
    expect(buildScorecard([], names).total).toMatchObject({ runs: 0, runRate: null, overs: '0.0' });
  });
});
