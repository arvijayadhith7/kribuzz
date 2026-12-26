'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/store';
import { Empty, ErrorBox } from '@/components/ui';

export default function Admin() {
  const { token, user, ready } = useAuth();
  const [status, setStatus] = useState<any>(null);
  const [metrics, setMetrics] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [speed, setSpeed] = useState(2500);
  const matchId = 'demo';

  const load = useCallback(() => {
    if (!token) return;
    api<any>(`/api/matches/${matchId}/simulator`, { token }).then((d) => { setStatus(d.simulator); setMetrics(d.metrics); setErr(null); }).catch((e: ApiError) => setErr(e.message));
  }, [token]);
  useEffect(() => { load(); const t = setInterval(load, 2000); return () => clearInterval(t); }, [load]);

  if (!ready) return null;
  if (!user) return <Empty>Please <Link className="underline" href="/login">log in</Link> as an admin.</Empty>;
  if (user.role !== 'admin') return <ErrorBox message="Admin access required. The server rejects simulation requests from fans." />;

  const act = async (body: object, label: string) => {
    setMsg(null); setErr(null);
    try { await api(`/api/matches/${matchId}/simulate`, { token, body }); setMsg(`${label}: done`); load(); } catch (e) { setErr((e as Error).message); }
  };
  const Btn = ({ b, label }: { b: object; label: string }) => <button className="btn-ghost" onClick={() => act(b, label)}>{label}</button>;

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-extrabold">Simulator controls</h1>
      {err && <ErrorBox message={err} />}
      {msg && <p role="status" className="text-sm text-emerald-300">{msg}</p>}
      <section className="card" aria-label="Controls">
        <div className="flex flex-wrap gap-2">
          <Btn b={{ action: 'ball' }} label="Bowl one ball" /><Btn b={{ action: 'over' }} label="Bowl an over" />
          <Btn b={{ action: 'pause' }} label="Pause" /><Btn b={{ action: 'resume' }} label="Resume" /><Btn b={{ action: 'reset' }} label="Reset match" />
        </div>
        <form className="mt-3 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act({ action: 'speed', intervalMs: speed }, 'Set speed'); }}>
          <div><label htmlFor="speed" className="mb-1 block text-sm">Ball interval (ms)</label><input id="speed" className="input w-40" type="number" min={200} max={60000} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} /></div>
          <button className="btn-primary">Apply</button>
        </form>
      </section>
      <section className="card" aria-label="Status">
        <h2 className="mb-2 font-bold text-pitch-100">Status</h2>
        {!status ? <Empty>Loading…</Empty> : (
          <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
            {[['Lease active', String(status.leaseActive)], ['Owner', status.owner ?? 'none'], ['Fence token', status.fence ?? '-'], ['Heartbeat age', status.heartbeatAgeMs != null ? `${status.heartbeatAgeMs} ms` : '-'],
              ['Paused', String(status.paused)], ['Interval', `${status.intervalMs} ms`], ['Latest seq', status.latestSeq], ['Last ball', status.lastBallAt ? new Date(status.lastBallAt).toLocaleTimeString() : '-']].map(([k, v]) => (
              <div key={String(k)}><dt className="text-slate-400">{k}</dt><dd className="break-all font-semibold">{String(v)}</dd></div>
            ))}
          </dl>
        )}
      </section>
      {metrics && (
        <section className="card" aria-label="Metrics">
          <h2 className="mb-2 font-bold text-pitch-100">Operational metrics</h2>
          <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
            {[['WebSocket connections', metrics.wsConnections], ['Publish delay p95', `${metrics.outboxPublishDelayMs.p95 ?? '-'} ms`], ['Replay gaps filled', metrics.replayGapsFilled], ['Slow-client drops', metrics.wsSlowClientDisconnects], ['AI job failures', metrics.aiJobFailures], ['AI fallbacks', metrics.aiFallbacks], ['Balls committed', metrics.ballsCommitted], ['Moderation rejected', metrics.moderationRejected]].map(([k, v]) => (
              <div key={String(k)}><dt className="text-slate-400">{k}</dt><dd className="font-semibold">{String(v)}</dd></div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
