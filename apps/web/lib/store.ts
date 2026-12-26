'use client';
import { create } from 'zustand';
import type { BallDTO, ChatMessageDTO, LeaderboardRow, ScoreSnapshot, UserDTO, WsServerMessage } from '@krikbuzz/shared';

export type ConnState = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface MatchSnapshot {
  id: string; teamA: string; teamB: string; status: string; latestSeq: number; cycle: number; currentInnings: number; maxOvers: number; lastResult: string | null;
  current: null | {
    inningsId: string; number: number; battingTeam: string; bowlingTeam: string; status: string; score: ScoreSnapshot; target: number | null;
    required: { runs: number; balls: number } | null; nextOver: number | null;
  };
}

interface AuthState { token: string | null; user: UserDTO | null; ready: boolean; setAuth: (t: string, u: UserDTO) => void; logout: () => void; hydrate: () => void }

export const useAuth = create<AuthState>((set) => ({
  token: null, user: null, ready: false,
  setAuth: (token, user) => { try { localStorage.setItem('km:auth', JSON.stringify({ token, user })); } catch { /* private mode */ } set({ token, user }); },
  logout: () => { try { localStorage.removeItem('km:auth'); } catch { /* ignore */ } set({ token: null, user: null }); },
  hydrate: () => {
    try {
      const raw = localStorage.getItem('km:auth');
      if (raw) { const { token, user } = JSON.parse(raw); set({ token, user, ready: true }); return; }
    } catch { /* ignore */ }
    set({ ready: true });
  },
}));

interface LiveState {
  matchId: string | null;
  conn: ConnState;
  offlineCached: string | null; // ISO time of cached data when running offline
  match: MatchSnapshot | null;
  lastSeq: number;
  balls: BallDTO[]; // newest last, capped
  score: ScoreSnapshot | null;
  commentary: Record<number, string>;
  leaderboard: LeaderboardRow[];
  chat: ChatMessageDTO[];
  notice: string | null;
  summaries: Record<string, string[]>;
  overResults: Array<{ innings: number; over: number; actualRuns: number; bucket: string }>;
  tick: number; // bumped on score-affecting events so panels can refetch
  reset: (matchId: string) => void;
  setConn: (c: ConnState) => void;
  setMatch: (m: MatchSnapshot, cachedAt?: string | null) => void;
  setLastSeq: (n: number) => void;
  applyBalls: (b: BallDTO[]) => void;
  handle: (m: WsServerMessage) => void;
  setCommentary: (rows: Array<{ ballSeq: number; text: string }>) => void;
  setLeaderboard: (rows: LeaderboardRow[]) => void;
  setChat: (rows: ChatMessageDTO[]) => void;
  addChat: (m: ChatMessageDTO) => void;
}

const MAX_BALLS = 60;

export const useLive = create<LiveState>((set, get) => ({
  matchId: null, conn: 'connecting', offlineCached: null, match: null, lastSeq: 0, balls: [], score: null, commentary: {}, leaderboard: [], chat: [],
  notice: null, summaries: {}, overResults: [], tick: 0,
  reset: (matchId) => set({ matchId, conn: 'connecting', offlineCached: null, match: null, lastSeq: 0, balls: [], score: null, commentary: {}, leaderboard: [], chat: [], notice: null, summaries: {}, overResults: [], tick: 0 }),
  setConn: (conn) => set({ conn }),
  setMatch: (match, cachedAt = null) => set({ match, offlineCached: cachedAt, score: get().score ?? match.current?.score ?? null }),
  setLastSeq: (lastSeq) => set({ lastSeq }),
  applyBalls: (incoming) => {
    const s = get();
    let last = s.lastSeq;
    const next = [...s.balls];
    let score = s.score;
    for (const b of incoming) {
      if (b.seq <= last) continue; // dedupe by sequence
      next.push(b);
      last = b.seq;
      score = b.score;
    }
    if (last === s.lastSeq) return;
    set({ balls: next.slice(-MAX_BALLS), lastSeq: last, score, tick: s.tick + 1 });
  },
  handle: (m) => {
    switch (m.type) {
      case 'ball': get().applyBalls([m.ball]); break;
      case 'commentary': set({ commentary: { ...get().commentary, [m.ballSeq]: m.text } }); break;
      case 'leaderboard': set({ leaderboard: m.top }); break;
      case 'chat': { const c = get().chat; if (!c.some((x) => x.id === m.message.id)) set({ chat: [...c, m.message].slice(-100) }); break; }
      case 'over_result': set({ overResults: [...get().overResults, { innings: m.innings, over: m.over, actualRuns: m.actualRuns, bucket: m.bucket }].slice(-20), tick: get().tick + 1 }); break;
      case 'innings_end': set({ notice: `Innings ${m.innings} complete: ${m.runs}/${m.wickets} (${m.overs} overs)`, tick: get().tick + 1 }); break;
      case 'match_status': set({ notice: m.result ? `${m.result}. ${m.note ?? ''}` : m.note ?? m.status, tick: get().tick + 1 }); break;
      case 'innings_summary': set({ summaries: { ...get().summaries, [m.inningsId]: m.highlights } }); break;
      default: break;
    }
  },
  setCommentary: (rows) => { const c = { ...get().commentary }; for (const r of rows) c[r.ballSeq] = r.text; set({ commentary: c }); },
  setLeaderboard: (leaderboard) => set({ leaderboard }),
  setChat: (chat) => set({ chat }),
  addChat: (m) => { const c = get().chat; if (!c.some((x) => x.id === m.id)) set({ chat: [...c, m].slice(-100) }); },
}));
