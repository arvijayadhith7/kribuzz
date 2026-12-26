'use client';
import { useLive } from '@/lib/store';
import { BallChip, Empty } from './ui';
import type { BallDTO } from '@krikbuzz/shared';

export function Scoreboard() {
  const { match, score } = useLive();
  const cur = match?.current;
  if (!match || !cur || !score) return null;
  return (
    <section className="card" aria-label="Scoreboard">
      <p className="text-xs uppercase tracking-wide text-slate-400">{match.teamA} vs {match.teamB} · Innings {cur.number}</p>
      <div className="mt-1 flex items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-pitch-100">{cur.battingTeam}</h2>
          {/* aria-live so screen readers hear score changes */}
          <p className="text-5xl font-extrabold tabular-nums" aria-live="polite" aria-atomic="true">
            {score.runs}<span className="text-slate-400">/{score.wickets}</span>
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-right text-sm">
          <dt className="text-slate-400">Overs</dt><dd className="font-semibold tabular-nums">{score.overs} / {match.maxOvers}</dd>
          <dt className="text-slate-400">Run rate</dt>
          <dd className="font-semibold tabular-nums">{score.runRate === null ? 'n/a' : score.runRate.toFixed(2)}</dd>
          {cur.target !== null && cur.required && (<><dt className="text-slate-400">Target</dt><dd className="font-semibold tabular-nums">{cur.target}</dd></>)}
        </dl>
      </div>
      {cur.required && (
        <p className="mt-3 rounded-lg bg-pitch-900/60 p-2 text-sm text-pitch-100">
          {cur.bowlingTeam} bowling. {cur.battingTeam} need <b>{cur.required.runs}</b> from <b>{cur.required.balls}</b> balls.
        </p>
      )}
      {match.lastResult && <p className="mt-3 text-xs text-slate-400">Last match: {match.lastResult}</p>}
    </section>
  );
}

function describe(b: BallDTO): string {
  if (b.wicket) return `WICKET: ${b.dismissed ?? b.batter} (${b.wicketType}).`;
  if (b.extraType === 'wide') return 'Wide.';
  if (b.extraType === 'noball') return `No-ball${b.runs ? `, ${b.runs} off the bat` : ''}.`;
  return b.runs === 0 ? 'Dot ball.' : `${b.runs} run${b.runs === 1 ? '' : 's'}.`;
}

export function LiveFeed() {
  const { balls, commentary, notice } = useLive();
  const recent = balls.slice(-6);
  const feed = [...balls].reverse().slice(0, 24);
  return (
    <section className="space-y-3" aria-label="Live feed">
      {notice && <p role="status" className="rounded-xl border border-pitch-600 bg-pitch-900/50 p-3 text-sm text-pitch-100">{notice}</p>}
      <div className="card">
        <h3 className="mb-2 text-sm font-semibold text-slate-300">Latest balls</h3>
        {recent.length ? <ol className="flex flex-wrap gap-2" aria-label="Recent deliveries, oldest first">{recent.map((b) => <BallChip key={b.seq} b={b} />)}</ol> : <Empty>Waiting for the next delivery…</Empty>}
      </div>
      <div className="card">
        <h3 className="mb-2 text-sm font-semibold text-slate-300">Ball by ball</h3>
        {feed.length === 0 ? <Empty>No balls yet.</Empty> : (
          <ul className="divide-y divide-ink-600" aria-live="polite" aria-relevant="additions">
            {feed.map((b) => (
              <li key={b.seq} className="flex gap-3 py-2">
                <span className="w-12 shrink-0 text-right text-sm font-bold tabular-nums text-pitch-100">{b.over}.{b.ballInOver}</span>
                <div className="min-w-0 text-sm">
                  <p className="font-medium">{b.bowler} to {b.batter}{b.wicket ? <span className="ml-2 rounded bg-rose-500 px-1.5 text-xs font-bold text-white">WICKET</span> : null}</p>
                  {/* AI/fallback commentary arrives asynchronously; until then show the verified delivery summary */}
                  <p className="text-slate-300">{commentary[b.seq] ?? describe(b)}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
