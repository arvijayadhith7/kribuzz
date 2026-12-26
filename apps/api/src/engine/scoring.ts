// Pure cricket scoring rules. No I/O, so every edge case is unit-testable in isolation.

export type ExtraType = 'wide' | 'noball' | null;

export interface Delivery {
  runs: number; // runs off the bat (0,1,2,3,4,6)
  extraType: ExtraType;
  wicket: boolean;
  wicketType?: string | null;
  /** For run-outs only: which batter is dismissed. Defaults to the striker. */
  dismissed?: 'striker' | 'nonStriker';
}

export interface InningsState {
  runs: number;
  wickets: number;
  legalBalls: number;
  maxOvers: number;
  target: number | null;
  strikerId: number;
  nonStrikerId: number;
  nextBatterPos: number; // index into battingOrder of the next batter to arrive
  battingOrder: number[];
  bowlers: number[];
  lastOverStarted: number;
}

export interface AppliedBall {
  over: number;
  ballInOver: number;
  batterId: number;
  nonStrikerId: number;
  bowlerId: number;
  runs: number;
  extras: number;
  extraType: ExtraType;
  totalRuns: number;
  wicket: boolean;
  wicketType: string | null;
  dismissedId: number | null;
  legal: boolean;
  scoreRuns: number;
  scoreWickets: number;
  scoreLegalBalls: number;
}

export interface ApplyResult {
  ball: AppliedBall;
  state: InningsState;
  overStarted: boolean; // first delivery of a new over (locks predictions)
  overCompleted: boolean; // sixth legal ball
  inningsComplete: boolean;
  reason: 'all_out' | 'overs_complete' | 'target_reached' | null;
}

export const MAX_WICKETS = 10;
export const VALID_RUNS = [0, 1, 2, 3, 4, 6];

export function validateDelivery(d: Delivery): void {
  if (!VALID_RUNS.includes(d.runs)) throw new Error(`invalid runs off the bat: ${d.runs}`);
  if (d.extraType === 'wide' && d.runs !== 0) throw new Error('runs cannot be scored off the bat on a wide');
  if (d.wicket) {
    const t = d.wicketType ?? '';
    if (d.extraType === 'noball' && t !== 'run out') throw new Error('only a run out is possible off a no-ball');
    if (d.extraType === 'wide' && t !== 'stumped' && t !== 'run out') throw new Error('only stumped or run out is possible off a wide');
  }
}

export function overOfLegalBalls(legalBefore: number): number {
  return Math.floor(legalBefore / 6) + 1;
}

export function bowlerForOver(bowlers: number[], over: number): number {
  return bowlers[(over - 1) % bowlers.length];
}

export function isInningsComplete(s: Pick<InningsState, 'runs' | 'wickets' | 'legalBalls' | 'maxOvers' | 'target'>) {
  if (s.target !== null && s.runs >= s.target) return 'target_reached' as const;
  if (s.wickets >= MAX_WICKETS) return 'all_out' as const;
  if (s.legalBalls >= s.maxOvers * 6) return 'overs_complete' as const;
  return null;
}

export function applyDelivery(state: InningsState, d: Delivery): ApplyResult {
  validateDelivery(d);
  const legal = d.extraType === null;
  const extras = d.extraType ? 1 : 0; // wide / no-ball penalty run
  const totalRuns = d.runs + extras;

  const over = overOfLegalBalls(state.legalBalls);
  const bowlerId = bowlerForOver(state.bowlers, over);
  const overStarted = over > state.lastOverStarted;

  const batterId = state.strikerId;
  const nonStrikerId = state.nonStrikerId;

  const legalAfter = state.legalBalls + (legal ? 1 : 0);
  const runsAfter = state.runs + totalRuns;
  const wicketsAfter = state.wickets + (d.wicket ? 1 : 0);

  // Who is dismissed
  let dismissedId: number | null = null;
  if (d.wicket) {
    dismissedId = d.wicketType === 'run out' && d.dismissed === 'nonStriker' ? nonStrikerId : batterId;
  }

  // Strike rotation: batters cross on odd runs off the bat, then swap again at the end of an over.
  let striker = batterId;
  let nonStriker = nonStrikerId;
  if (d.runs % 2 === 1) [striker, nonStriker] = [nonStriker, striker];
  let nextPos = state.nextBatterPos;
  if (d.wicket && dismissedId !== null && wicketsAfter < MAX_WICKETS) {
    const incoming = state.battingOrder[nextPos];
    nextPos += 1;
    if (striker === dismissedId) striker = incoming;
    else nonStriker = incoming;
  }
  const overCompleted = legal && legalAfter % 6 === 0;
  if (overCompleted) [striker, nonStriker] = [nonStriker, striker];

  const next: InningsState = {
    ...state,
    runs: runsAfter,
    wickets: wicketsAfter,
    legalBalls: legalAfter,
    strikerId: striker,
    nonStrikerId: nonStriker,
    nextBatterPos: nextPos,
    lastOverStarted: Math.max(state.lastOverStarted, over),
  };
  const reason = isInningsComplete(next);

  return {
    ball: {
      over,
      ballInOver: legalAfter - (over - 1) * 6,
      batterId,
      nonStrikerId,
      bowlerId,
      runs: d.runs,
      extras,
      extraType: d.extraType,
      totalRuns,
      wicket: d.wicket,
      wicketType: d.wicket ? d.wicketType ?? 'bowled' : null,
      dismissedId,
      legal,
      scoreRuns: runsAfter,
      scoreWickets: wicketsAfter,
      scoreLegalBalls: legalAfter,
    },
    state: next,
    overStarted,
    overCompleted,
    inningsComplete: reason !== null,
    reason,
  };
}
