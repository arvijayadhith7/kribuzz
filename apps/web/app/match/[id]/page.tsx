'use client';
import { use, useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { LiveSocket } from '@/lib/ws';
import { useLive, type MatchSnapshot } from '@/lib/store';
import { ConnectionBadge, ErrorBox, Skeleton } from '@/components/ui';
import { LiveFeed, Scoreboard } from '@/components/live';
import { AskPanel, ChatPanel, LeaderboardPanel, PredictionsPanel, ScorecardPanel } from '@/components/panels';
import type { BallDTO, WsServerMessage } from '@krikbuzz/shared';

const TABS = [
  { id: 'live', label: 'Live' }, { id: 'scorecard', label: 'Scorecard' }, { id: 'predict', label: 'Predict' },
  { id: 'board', label: 'Leaderboard' }, { id: 'chat', label: 'Chat' }, { id: 'ask', label: 'Ask' },
] as const;
type Tab = (typeof TABS)[number]['id'];

const seqKey = (id: string) => `km:lastSeq:${id}`;
const snapKey = (id: string) => `km:snapshot:${id}`;
const safeGet = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const safeSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

export default function MatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { conn, offlineCached, match } = useLive();
  const [tab, setTab] = useState<Tab>('live');
  const [error, setError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState(false);
  const sockRef = useRef<LiveSocket | null>(null);
  const alertsRef = useRef(false);
  alertsRef.current = alerts;

  const bootstrap = useCallback(async () => {
    const L = useLive.getState();
    try {
      const { match: snap } = await api<{ match: MatchSnapshot }>(`/api/matches/${id}`);
      L.setMatch(snap, null);
      safeSet(snapKey(id), JSON.stringify({ at: new Date().toISOString(), snap }));
      // Resume from the persisted sequence if it is recent, otherwise from the last 30 balls.
      const persisted = parseInt(safeGet(seqKey(id)) ?? '', 10);
      const from = Number.isFinite(persisted) && persisted <= snap.latestSeq && snap.latestSeq - persisted <= 200 ? persisted : Math.max(0, snap.latestSeq - 30);
      const balls = await api<{ balls: BallDTO[] }>(`/api/matches/${id}/balls?since=${from}`);
      useLive.setState({ lastSeq: from });
      L.applyBalls(balls.balls);
      useLive.setState({ lastSeq: Math.max(useLive.getState().lastSeq, snap.latestSeq) });
      const [c, lb] = await Promise.all([
        api<{ commentary: Array<{ ballSeq: number; text: string }> }>(`/api/matches/${id}/commentary?limit=40`).catch(() => ({ commentary: [] })),
        api<{ leaderboard: any[] }>(`/api/matches/${id}/leaderboard`).catch(() => ({ leaderboard: [] })),
      ]);
      L.setCommentary(c.commentary);
      L.setLeaderboard(lb.leaderboard);
      setError(null);
      return true;
    } catch (e) {
      // Offline PWA: show the last cached snapshot, clearly labelled.
      const cached = safeGet(snapKey(id));
      if (cached) { const { at, snap } = JSON.parse(cached); L.setMatch(snap, at); setError(null); }
      else setError(e instanceof ApiError && e.status === 404 ? 'Match not found.' : (e as Error).message);
      return false;
    }
  }, [id]);

  useEffect(() => {
    useLive.getState().reset(id);
    let sock: LiveSocket | null = null;
    let cancelled = false;
    (async () => {
      await bootstrap();
      if (cancelled) return;
      sock = new LiveSocket({
        matchId: id,
        getSince: () => useLive.getState().lastSeq,
        onState: (s) => {
          useLive.getState().setConn(s);
          if (s === 'live') void api<{ match: MatchSnapshot }>(`/api/matches/${id}`).then((r) => { useLive.getState().setMatch(r.match, null); }).catch(() => {});
        },
        onResync: async () => { useLive.getState().reset(id); safeSet(seqKey(id), '0'); await bootstrap(); },
        onMessage: (m: WsServerMessage) => {
          const L = useLive.getState();
          L.handle(m);
          if (m.type === 'ball') {
            safeSet(seqKey(id), String(useLive.getState().lastSeq));
            // keep header snapshot (target, next over...) fresh whenever the score-affecting state changes
            if (m.ball.wicket || m.ball.ballInOver === 6 || m.seq % 5 === 0) void api<{ match: MatchSnapshot }>(`/api/matches/${id}`).then((r) => useLive.getState().setMatch(r.match, null)).catch(() => {});
          }
          if (m.type === 'wicket' && alertsRef.current && document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification('Wicket!', { body: m.text, tag: `w-${m.ballSeq}` });
          if (m.type === 'innings_end' || m.type === 'match_status' || m.type === 'over_result') void api<{ match: MatchSnapshot }>(`/api/matches/${id}`).then((r) => useLive.getState().setMatch(r.match, null)).catch(() => {});
        },
      });
      sockRef.current = sock;
      sock.start();
    })();
    return () => { cancelled = true; sock?.stop(); };
  }, [id, bootstrap]);

  const enableAlerts = async () => {
    if (!('Notification' in window)) return;
    const p = await Notification.requestPermission();
    setAlerts(p === 'granted');
  };

  const onKey = (e: React.KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    if (e.key === 'ArrowRight') { setTab(TABS[(i + 1) % TABS.length].id); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { setTab(TABS[(i - 1 + TABS.length) % TABS.length].id); e.preventDefault(); }
  };

  if (error) return <ErrorBox message={error} onRetry={() => void bootstrap()} />;
  const panelTab: Exclude<Tab, 'live'> = tab === 'live' ? 'scorecard' : tab;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-extrabold">{match ? `${match.teamA} vs ${match.teamB}` : 'Match centre'}</h1>
        <div className="flex items-center gap-2">
          {'Notification' in (typeof window === 'undefined' ? {} : window) && <button className="btn-ghost !min-h-[36px] text-xs" onClick={enableAlerts} aria-pressed={alerts}>{alerts ? 'Wicket alerts on' : 'Wicket alerts'}</button>}
          <ConnectionBadge conn={conn} />
        </div>
      </div>
      {offlineCached && <p role="status" className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-3 text-sm text-amber-200">Offline: showing the scorecard cached at {new Date(offlineCached).toLocaleTimeString()}. It may be out of date.</p>}
      {conn === 'reconnecting' && <p role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2 text-sm text-amber-200">Connection lost. Reconnecting and catching up on any missed balls…</p>}

      {!match ? <div className="space-y-3"><Skeleton className="h-40" /><Skeleton className="h-24" /></div> : (
        <>
          <Scoreboard />
          <div role="tablist" aria-label="Match sections" className="sticky top-[53px] z-20 -mx-4 flex gap-1 overflow-x-auto border-b border-ink-500 bg-ink-900/95 px-4 py-2" onKeyDown={onKey}>
            {TABS.map((t) => (
              <button key={t.id} role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} tabIndex={tab === t.id ? 0 : -1}
                onClick={() => setTab(t.id)} className={`btn !min-h-[40px] shrink-0 ${t.id === 'live' ? 'lg:hidden' : ''} ${tab === t.id ? 'bg-pitch-600 text-white' : tab === 'live' && t.id === 'scorecard' ? 'text-slate-300 hover:bg-ink-600 lg:bg-pitch-600 lg:text-white' : 'text-slate-300 hover:bg-ink-600'}`}>
                {t.label}
              </button>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-[1fr_400px]">
            <div id="panel-live" role="tabpanel" aria-labelledby="tab-live" className={tab === 'live' ? 'block' : 'hidden lg:block'}><LiveFeed /></div>
            <div id={`panel-${panelTab}`} role="tabpanel" aria-labelledby={`tab-${panelTab}`} className={tab !== 'live' ? 'block' : 'hidden lg:block'}>
              {panelTab === 'scorecard' && <ScorecardPanel matchId={id} />}
              {panelTab === 'predict' && <PredictionsPanel matchId={id} />}
              {panelTab === 'board' && <LeaderboardPanel matchId={id} />}
              {panelTab === 'chat' && <ChatPanel matchId={id} />}
              {panelTab === 'ask' && <AskPanel matchId={id} />}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
