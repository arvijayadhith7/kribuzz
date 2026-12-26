// Shared contracts: pure, dependency-free, safe for both API and web.

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export function bucketForRuns(runs: number): Bucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}
export function bucketIndex(b: Bucket): number {
  return BUCKETS.indexOf(b);
}

export const POINTS_EXACT = 10;
export const POINTS_ADJACENT = 3;

/**
 * Prediction scoring. Interpretation of "3 for the next bucket" (documented in docs/DECISIONS.md):
 * 10 points for the exact bucket, 3 points when the prediction is in the bucket directly
 * adjacent (one step either side) to the actual bucket, otherwise 0.
 */
export function predictionPoints(predicted: Bucket, actualRuns: number): number {
  const diff = Math.abs(bucketIndex(predicted) - bucketIndex(bucketForRuns(actualRuns)));
  if (diff === 0) return POINTS_EXACT;
  if (diff === 1) return POINTS_ADJACENT;
  return 0;
}

/** 33 legal balls -> "5.3" (completed overs . balls), never "5.5". */
export function formatOvers(legalBalls: number): string {
  const n = Math.max(0, Math.floor(legalBalls));
  return `${Math.floor(n / 6)}.${n % 6}`;
}

/** Run rate per over. Returns null (unavailable) when no legal balls have been bowled. */
export function runRate(runs: number, legalBalls: number): number | null {
  if (legalBalls <= 0) return null;
  return Math.round(((runs * 6) / legalBalls) * 100) / 100;
}

export interface ScoreSnapshot {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number | null;
}

export interface BallDTO {
  matchId: string;
  seq: number;
  inningsId: string;
  innings: number; // 1 or 2
  cycle: number;
  over: number; // 1-based over the delivery belongs to
  ballInOver: number; // legal balls completed in that over after this delivery (0-6)
  batter: string;
  nonStriker: string;
  bowler: string;
  runs: number; // runs off the bat
  extras: number;
  extraType: 'wide' | 'noball' | null;
  totalRuns: number; // runs + extras
  wicket: boolean;
  wicketType: string | null;
  dismissed: string | null;
  legal: boolean;
  score: ScoreSnapshot;
  createdAt: string;
}

export type WsServerMessage =
  | { type: 'hello'; matchId: string; latestSeq: number; replayFrom: number | null; serverTime: number }
  | { type: 'ball'; matchId: string; seq: number; ball: BallDTO; score: ScoreSnapshot; createdAt: string; sentAt?: number; replay?: boolean }
  | { type: 'replay_done'; matchId: string; through: number }
  | { type: 'resync'; matchId: string; reason: string; latestSeq: number }
  | { type: 'commentary'; matchId: string; ballSeq: number; text: string; source: string }
  | { type: 'leaderboard'; matchId: string; top: LeaderboardRow[] }
  | { type: 'over_result'; matchId: string; inningsId: string; innings: number; over: number; actualRuns: number; bucket: Bucket }
  | { type: 'chat'; matchId: string; message: ChatMessageDTO }
  | { type: 'innings_end'; matchId: string; innings: number; runs: number; wickets: number; overs: string }
  | { type: 'innings_summary'; matchId: string; inningsId: string; highlights: string[] }
  | { type: 'match_status'; matchId: string; status: string; cycle: number; note?: string; result?: string }
  | { type: 'wicket'; matchId: string; ballSeq: number; text: string }
  | { type: 'pong'; t: number };

export interface LeaderboardRow {
  rank: number;
  userId: string;
  name: string;
  points: number;
  correct: number;
  scored: number;
}

export interface ChatMessageDTO {
  id: string;
  matchId: string;
  text: string;
  createdAt: string;
  user: { id: string; name: string };
}

export interface UserDTO {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}
