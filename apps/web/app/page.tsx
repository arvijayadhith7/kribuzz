'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { MatchSnapshot } from '@/lib/store';
import { Empty, ErrorBox, Skeleton } from '@/components/ui';

export default function Home() {
  const [matches, setMatches] = useState<MatchSnapshot[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => api<{ matches: MatchSnapshot[] }>('/api/matches').then((d) => { setMatches(d.matches); setErr(null); }).catch((e) => setErr(e.message)), []);
  useEffect(() => { void load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-2 border-b border-ink-500/60 pb-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">Live matches</h1>
          <p className="mt-1 text-sm text-slate-400">Real-time ball-by-ball scores, predictions, and AI commentary</p>
        </div>
      </div>
      {err && !matches && <ErrorBox message={err} onRetry={load} />}
      {!matches && !err && <div className="grid gap-4 sm:grid-cols-2"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>}
      {matches && matches.length === 0 && <Empty>No matches right now. Check back soon.</Empty>}
      <div className="grid gap-4 sm:grid-cols-2">
        {matches?.map((m) => (
          <Link key={m.id} href={`/match/${m.id}`} className="card group block hover:-translate-y-0.5 hover:border-pitch-500/80 hover:shadow-pitch-500/10">
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/15 px-2.5 py-0.5 font-bold tracking-wide text-rose-300 ring-1 ring-rose-500/30"><span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-rose-400" />LIVE</span>
              <span className="font-medium text-slate-400">Cycle {m.cycle} · ball #{m.latestSeq}</span>
            </div>
            <h2 className="mt-3 text-lg font-bold tracking-tight">{m.teamA} <span className="font-normal text-slate-500">vs</span> {m.teamB}</h2>
            {m.current && (
              <p className="mt-2 text-3xl font-extrabold tabular-nums tracking-tight">
                {m.current.score.runs}/{m.current.score.wickets} <span className="text-sm font-medium text-slate-400">{m.current.battingTeam} · {m.current.score.overs} ov</span>
              </p>
            )}
            {m.current?.required && <p className="mt-1.5 text-sm font-medium text-pitch-100">Need {m.current.required.runs} from {m.current.required.balls} balls</p>}
            <p className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-pitch-500 transition group-hover:translate-x-0.5">Open match centre →</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
