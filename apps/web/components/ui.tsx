'use client';
import Link from 'next/link';
import { useEffect } from 'react';
import { useAuth, type ConnState } from '@/lib/store';
import type { BallDTO } from '@krikbuzz/shared';

export function NavBar() {
  const { user, logout, hydrate, ready } = useAuth();
  useEffect(() => { if (!ready) hydrate(); }, [ready, hydrate]);
  return (
    <header className="sticky top-0 z-30 border-b border-ink-500 bg-ink-900/90 backdrop-blur">
      <nav className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2" aria-label="Main">
        <Link href="/" className="flex items-center gap-2 text-lg font-extrabold tracking-tight text-pitch-100">
          <span aria-hidden className="grid h-8 w-8 place-items-center rounded-full bg-pitch-500 text-ink-900">K</span> Krikbuzz Live
        </Link>
        <div className="flex items-center gap-2 text-sm">
          {user?.role === 'admin' && <Link className="btn-ghost" href="/admin">Admin</Link>}
          {user ? (
            <>
              <span className="hidden text-slate-300 sm:inline">Hi, {user.name}</span>
              <button className="btn-ghost" onClick={logout}>Log out</button>
            </>
          ) : (
            <>
              <Link className="btn-ghost" href="/login">Log in</Link>
              <Link className="btn-primary" href="/signup">Sign up</Link>
            </>
          )}
        </div>
      </nav>
    </header>
  );
}

export function ConnectionBadge({ conn }: { conn: ConnState }) {
  const map: Record<ConnState, { label: string; cls: string }> = {
    live: { label: 'Live', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50' },
    connecting: { label: 'Connecting…', cls: 'bg-sky-500/20 text-sky-300 border-sky-500/50' },
    reconnecting: { label: 'Reconnecting…', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/50' },
    offline: { label: 'Offline', cls: 'bg-rose-500/20 text-rose-300 border-rose-500/50' },
  };
  const m = map[conn];
  return (
    <span role="status" aria-live="polite" className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${m.cls}`}>
      <span aria-hidden className={`h-2 w-2 rounded-full bg-current ${conn === 'live' ? 'animate-pulse' : ''}`} />
      {m.label}
    </span>
  );
}

export const Skeleton = ({ className = 'h-20' }: { className?: string }) => <div aria-hidden className={`skeleton ${className}`} />;

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-xl border border-rose-500/50 bg-rose-500/10 p-3 text-sm text-rose-200">
      {message}
      {onRetry && <button className="ml-3 underline" onClick={onRetry}>Try again</button>}
    </div>
  );
}
export const Empty = ({ children }: { children: React.ReactNode }) => <p className="rounded-xl border border-dashed border-ink-500 p-4 text-center text-sm text-slate-400">{children}</p>;

export function BallChip({ b }: { b: BallDTO }) {
  let label = String(b.runs);
  let cls = 'bg-ink-600 text-slate-200';
  if (b.wicket) { label = 'W'; cls = 'bg-rose-500 text-white'; }
  else if (b.extraType === 'wide') { label = 'Wd'; cls = 'bg-amber-500/30 text-amber-200'; }
  else if (b.extraType === 'noball') { label = `Nb${b.runs ? '+' + b.runs : ''}`; cls = 'bg-amber-500/30 text-amber-200'; }
  else if (b.runs === 6) cls = 'bg-fuchsia-500 text-white';
  else if (b.runs === 4) cls = 'bg-sky-500 text-white';
  else if (b.runs === 0) label = '•';
  const desc = b.wicket ? 'wicket' : b.extraType ? b.extraType : `${b.runs} run${b.runs === 1 ? '' : 's'}`;
  return <li className={`grid h-9 min-w-9 place-items-center rounded-full px-2 text-sm font-bold ${cls}`} aria-label={`over ${b.over}.${b.ballInOver}: ${desc}`}>{label}</li>;
}
