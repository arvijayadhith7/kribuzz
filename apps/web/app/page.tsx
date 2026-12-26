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
    <div className="space-y-4">
      <h1 className="text-2xl font-extrabold">Live matches</h1>
      {err && !matches && <ErrorBox message={err} onRetry={load} />}
      {!matches && !err && <div className="grid gap-3 sm:grid-cols-2"><Skeleton className="h-36" /><Skeleton className="h-36" /></div>}
      {matches && matches.length === 0 && <Empty>No matches right now. Check back soon.</Empty>}
      <div className="grid gap-3 sm:grid-cols-2">
        {matches?.map((m) => (
          <Link key={m.id} href={`/match/${m.id}`} className="card block transition hover:border-pitch-500">
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 px-2 py-0.5 font-bold text-rose-300"><span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-rose-400" />LIVE</span>
              <span className="text-slate-400">Cycle {m.cycle} · ball #{m.latestSeq}</span>
            </div>
            <h2 className="mt-2 text-lg font-bold">{m.teamA} <span className="text-slate-500">vs</span> {m.teamB}</h2>
            {m.current && (
              <p className="mt-1 text-3xl font-extrabold tabular-nums">
                {m.current.score.runs}/{m.current.score.wickets} <span className="text-sm font-normal text-slate-400">{m.current.battingTeam} · {m.current.score.overs} ov</span>
              </p>
            )}
            {m.current?.required && <p className="mt-1 text-sm text-pitch-100">Need {m.current.required.runs} from {m.current.required.balls} balls</p>}
            <p className="mt-3 text-sm font-semibold text-pitch-500">Open match centre →</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
