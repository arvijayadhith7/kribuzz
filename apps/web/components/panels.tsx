'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { BUCKETS, type Bucket } from '@krikbuzz/shared';
import { api, ApiError } from '@/lib/api';
import { useAuth, useLive } from '@/lib/store';
import { Empty, ErrorBox, Skeleton } from './ui';

/* ---------- Scorecard ---------- */
interface SC { innings: Array<{ id: string; number: number; battingTeam: string; bowlingTeam: string; total: any; extras: any; batting: any[]; bowling: any[]; fallOfWickets: any[]; striker: string | null; nonStriker: string | null; target: number | null }> }

export function ScorecardPanel({ matchId }: { matchId: string }) {
  const tick = useLive((s) => s.tick);
  const [data, setData] = useState<SC | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => api<SC>(`/api/matches/${matchId}/scorecard`).then((d) => { setData(d); setErr(null); }).catch((e) => setErr(e.message)), [matchId]);
  useEffect(() => { const t = setTimeout(load, 300); return () => clearTimeout(t); }, [load, tick]); // debounced refresh on new events
  if (err && !data) return <ErrorBox message={err} onRetry={load} />;
  if (!data) return <div className="space-y-2"><Skeleton className="h-32" /><Skeleton className="h-32" /></div>;
  return (
    <div className="space-y-4">
      {data.innings.map((i) => (
        <section key={i.id} className="card overflow-x-auto" aria-label={`Innings ${i.number} scorecard`}>
          <h3 className="font-bold text-pitch-100">{i.battingTeam} <span className="font-normal text-slate-400">innings {i.number}</span></h3>
          <p className="mb-2 text-2xl font-extrabold tabular-nums">{i.total.runs}/{i.total.wickets} <span className="text-sm font-normal text-slate-400">({i.total.overs} ov, RR {i.total.runRate ?? 'n/a'})</span></p>
          <table className="w-full min-w-[320px] text-sm">
            <caption className="sr-only">Batting</caption>
            <thead className="text-left text-xs text-slate-400"><tr><th scope="col">Batter</th><th scope="col" className="text-right">R</th><th scope="col" className="text-right">B</th><th scope="col" className="text-right">4s</th><th scope="col" className="text-right">6s</th><th scope="col" className="text-right">SR</th></tr></thead>
            <tbody>
              {i.batting.map((b) => (
                <tr key={b.playerId} className="border-t border-ink-600">
                  <th scope="row" className="py-1 text-left font-medium">{b.name}{(b.name === i.striker) && '*'}<div className="text-xs font-normal text-slate-400">{b.out ? (b.howOut === 'run out' ? 'run out' : `${b.howOut} b ${b.bowler}`) : 'not out'}</div></th>
                  <td className="text-right font-bold tabular-nums">{b.runs}</td><td className="text-right tabular-nums">{b.balls}</td><td className="text-right tabular-nums">{b.fours}</td><td className="text-right tabular-nums">{b.sixes}</td><td className="text-right tabular-nums">{b.strikeRate ?? '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-sm text-slate-300">Extras: {i.extras.total} (wd {i.extras.wides}, nb {i.extras.noBalls})</p>
          <table className="mt-3 w-full min-w-[320px] text-sm">
            <caption className="sr-only">Bowling</caption>
            <thead className="text-left text-xs text-slate-400"><tr><th scope="col">Bowler</th><th scope="col" className="text-right">O</th><th scope="col" className="text-right">M</th><th scope="col" className="text-right">R</th><th scope="col" className="text-right">W</th><th scope="col" className="text-right">Econ</th></tr></thead>
            <tbody>
              {i.bowling.map((b) => (
                <tr key={b.playerId} className="border-t border-ink-600"><th scope="row" className="py-1 text-left font-medium">{b.name}</th>
                  <td className="text-right tabular-nums">{b.overs}</td><td className="text-right tabular-nums">{b.maidens}</td><td className="text-right tabular-nums">{b.runs}</td><td className="text-right font-bold tabular-nums">{b.wickets}</td><td className="text-right tabular-nums">{b.economy ?? '–'}</td></tr>
              ))}
            </tbody>
          </table>
          {i.fallOfWickets.length > 0 && <p className="mt-3 text-xs text-slate-400">Fall of wickets: {i.fallOfWickets.map((w) => `${w.runs}-${w.wicket} (${w.batter}, ${w.over} ov)`).join(', ')}</p>}
        </section>
      ))}
      {data.innings.length === 0 && <Empty>No innings yet.</Empty>}
    </div>
  );
}

/* ---------- Predictions ---------- */
interface Pred { id: string; cycle: number; innings: number; over: number; bucket: Bucket; status: string; points: number | null; actualRuns: number | null }

export function PredictionsPanel({ matchId }: { matchId: string }) {
  const { token } = useAuth();
  const { match, tick } = useLive();
  const [mine, setMine] = useState<Pred[]>([]);
  const [bucket, setBucket] = useState<Bucket | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const cur = match?.current;
  const refresh = useCallback(() => { if (token) api<{ predictions: Pred[] }>(`/api/matches/${matchId}/predictions/me`, { token }).then((d) => setMine(d.predictions)).catch(() => {}); }, [matchId, token]);
  useEffect(() => { refresh(); }, [refresh, tick]);

  if (!token) return <Empty>Log in to predict each over. <Link className="underline" href="/login">Log in</Link> or <Link className="underline" href="/signup">sign up</Link>.</Empty>;
  const over = cur?.nextOver ?? null;
  const already = over !== null && mine.some((p) => p.innings === cur?.number && p.over === over && p.cycle === match?.cycle);

  const submit = async () => {
    if (!cur || over === null || !bucket) return;
    setBusy(true); setMsg(null);
    try {
      await api(`/api/matches/${matchId}/predictions`, { token, body: { innings: cur.number, over, bucket } });
      setMsg({ ok: true, text: `Prediction saved for over ${over}. It locks when the over starts.` });
      refresh();
    } catch (e) {
      const err = e as ApiError;
      setMsg({ ok: false, text: err.status === 409 ? (err.body?.error === 'already_predicted' ? `You already predicted over ${over}.` : `Over ${over} has just started, so predictions are locked. Try the next one.`) : err.message });
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <section className="card" aria-label="Make a prediction">
        <h3 className="font-bold text-pitch-100">Predict the next over</h3>
        {over === null ? <Empty>No over is open for predictions right now.</Empty> : (
          <>
            <p className="mt-1 text-sm text-slate-300">How many runs will be scored in <b>over {over}</b> (innings {cur?.number})? 10 pts for the exact bucket, 3 pts for the adjacent bucket.</p>
            <fieldset className="mt-3 grid grid-cols-3 gap-2" disabled={busy || already}>
              <legend className="sr-only">Run bucket</legend>
              {BUCKETS.map((b) => (
                <label key={b} className={`btn cursor-pointer border ${bucket === b ? 'border-pitch-500 bg-pitch-700 text-white' : 'border-ink-500 text-slate-200'} ${already ? 'opacity-50' : ''}`}>
                  <input type="radio" name="bucket" className="sr-only" checked={bucket === b} onChange={() => setBucket(b)} />{b} runs
                </label>
              ))}
            </fieldset>
            <button className="btn-primary mt-3 w-full" onClick={submit} disabled={!bucket || busy || already}>{already ? 'Locked in for this over' : busy ? 'Saving…' : 'Lock in prediction'}</button>
          </>
        )}
        {msg && <p role="status" className={`mt-2 text-sm ${msg.ok ? 'text-emerald-300' : 'text-rose-300'}`}>{msg.text}</p>}
      </section>
      <section className="card" aria-label="Your predictions">
        <h3 className="mb-2 font-bold text-pitch-100">Your predictions</h3>
        {mine.length === 0 ? <Empty>No predictions yet.</Empty> : (
          <ul className="divide-y divide-ink-600">
            {mine.slice(0, 12).map((p) => (
              <li key={p.id} className="flex items-center justify-between py-2 text-sm">
                <span>Inn {p.innings} · over {p.over}: <b>{p.bucket}</b></span>
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${p.status === 'scored' ? (p.points === 10 ? 'bg-emerald-500/30 text-emerald-200' : p.points ? 'bg-amber-500/30 text-amber-200' : 'bg-ink-600 text-slate-300') : 'bg-sky-500/20 text-sky-200'}`}>
                  {p.status === 'scored' ? `${p.points} pts (${p.actualRuns} runs)` : p.status === 'locked' ? 'Locked' : p.status === 'void' ? 'Void' : 'Open'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ---------- Leaderboard ---------- */
export function LeaderboardPanel({ matchId }: { matchId: string }) {
  const { token, user } = useAuth();
  const { leaderboard, setLeaderboard } = useLive();
  const [me, setMe] = useState<any>(null);
  const [loaded, setLoaded] = useState(false);
  const tick = useLive((s) => s.tick);
  useEffect(() => {
    api<{ leaderboard: any[]; me: any }>(`/api/matches/${matchId}/leaderboard`, { token }).then((d) => { setLeaderboard(d.leaderboard); setMe(d.me); setLoaded(true); }).catch(() => setLoaded(true));
  }, [matchId, token, setLeaderboard, tick]);
  if (!loaded) return <Skeleton className="h-40" />;
  return (
    <section className="card" aria-label="Leaderboard">
      <h3 className="mb-2 font-bold text-pitch-100">Leaderboard</h3>
      {leaderboard.length === 0 ? <Empty>No scored predictions yet. Be the first!</Empty> : (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-400"><tr><th scope="col" className="w-10">#</th><th scope="col">Fan</th><th scope="col" className="text-right">Pts</th><th scope="col" className="text-right">Hits</th></tr></thead>
          <tbody>
            {leaderboard.slice(0, 20).map((r) => (
              <tr key={r.userId} className={`border-t border-ink-600 ${r.userId === user?.id ? 'bg-pitch-900/60 font-semibold' : ''}`} aria-current={r.userId === user?.id ? 'true' : undefined}>
                <td className="py-2 tabular-nums">{r.rank}</td><th scope="row" className="text-left font-medium">{r.name}{r.userId === user?.id && ' (you)'}</th>
                <td className="text-right font-bold tabular-nums">{r.points}</td><td className="text-right tabular-nums">{r.correct}/{r.scored}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {me && !leaderboard.slice(0, 20).some((r) => r.userId === me.userId) && <p className="mt-3 rounded-lg bg-pitch-900/60 p-2 text-sm">Your rank: <b>#{me.rank}</b> with <b>{me.points}</b> pts</p>}
    </section>
  );
}

/* ---------- Chat ---------- */
export function ChatPanel({ matchId }: { matchId: string }) {
  const { token, user } = useAuth();
  const { chat, setChat } = useLive();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => { api<{ messages: any[] }>(`/api/matches/${matchId}/chat`).then((d) => setChat(d.messages)).catch(() => {}); }, [matchId, setChat]);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight }); }, [chat.length]);
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(t); }, [wait]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy || wait > 0) return;
    setBusy(true); setErr(null);
    try {
      const r = await api<{ message: any }>(`/api/matches/${matchId}/chat`, { token, body: { text } });
      useLive.getState().addChat(r.message);
      setText('');
    } catch (e2) {
      const er = e2 as ApiError;
      if (er.status === 429) { const s = Math.max(1, Math.ceil((er.body?.retryAfterMs ?? 5000) / 1000)); setWait(s); setErr(`You're sending messages too fast (limit: 5 per 10 seconds).`); }
      else if (er.status === 422) setErr(`Message not sent: ${er.body?.reason ?? 'it was flagged by moderation'}. Please keep it friendly.`);
      else if (er.status === 503) setErr('Chat moderation is temporarily unavailable. Your message was not sent; please try again in a moment.');
      else setErr(er.message);
    } finally { setBusy(false); }
  };

  return (
    <section className="card flex flex-col" aria-label="Fan chat">
      <h3 className="mb-2 font-bold text-pitch-100">Fan chat <span className="text-xs font-normal text-slate-400">· moderated</span></h3>
      <ul ref={listRef} className="mb-3 max-h-80 min-h-40 space-y-2 overflow-y-auto" role="log" aria-live="polite" aria-label="Chat messages">
        {chat.length === 0 && <li><Empty>No messages yet. Say hello!</Empty></li>}
        {chat.map((m) => (
          <li key={m.id} className={`rounded-xl px-3 py-2 text-sm ${m.user.id === user?.id ? 'ml-6 bg-pitch-800' : 'mr-6 bg-ink-600'}`}>
            <span className="font-semibold text-pitch-100">{m.user.name}</span> <span className="text-xs text-slate-400">{new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            <p className="break-words">{m.text}</p>
          </li>
        ))}
      </ul>
      {token ? (
        <form onSubmit={send} className="space-y-2">
          <label htmlFor="chat-input" className="sr-only">Message</label>
          <div className="flex gap-2">
            <input id="chat-input" className="input" value={text} onChange={(e) => setText(e.target.value)} maxLength={280} placeholder="Say something about the match…" autoComplete="off" />
            <button className="btn-primary" disabled={busy || wait > 0 || !text.trim()}>{wait > 0 ? `${wait}s` : busy ? '…' : 'Send'}</button>
          </div>
          {err && <p role="alert" className="text-sm text-rose-300">{err}{wait > 0 ? ` Try again in ${wait}s.` : ''}</p>}
        </form>
      ) : <Empty><Link className="underline" href="/login">Log in</Link> to join the chat.</Empty>}
    </section>
  );
}

/* ---------- Ask the match ---------- */
export function AskPanel({ matchId }: { matchId: string }) {
  const { token } = useAuth();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ q: string; answer: string; refused: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const speechOk = typeof window !== 'undefined' && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

  const ask = async (question: string) => {
    if (!question.trim()) return;
    setBusy(true); setErr(null);
    try {
      const r = await api<{ answer: string; refused: boolean }>(`/api/matches/${matchId}/ask`, { token, body: { question } });
      setRes({ q: question, answer: r.answer, refused: r.refused });
      if ('speechSynthesis' in window && !r.refused) { try { window.speechSynthesis.speak(new SpeechSynthesisUtterance(r.answer)); } catch { /* ignore */ } }
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const listen = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return;
    const r = new SR(); r.lang = 'en-IN'; r.interimResults = false;
    r.onresult = (ev: any) => { const t = ev.results[0][0].transcript as string; setQ(t); void ask(t); };
    r.onend = () => setListening(false); r.onerror = () => setListening(false);
    setListening(true); r.start();
  };

  return (
    <section className="card" aria-label="Ask the match">
      <h3 className="font-bold text-pitch-100">Ask the match</h3>
      <p className="mb-3 text-sm text-slate-300">Answers come from the live scorecard only. Unsupported questions are politely refused.</p>
      <form onSubmit={(e) => { e.preventDefault(); void ask(q); }} className="flex gap-2">
        <label htmlFor="ask-input" className="sr-only">Your question</label>
        <input id="ask-input" className="input" value={q} onChange={(e) => setQ(e.target.value)} maxLength={300} placeholder="e.g. Who is the top scorer?" />
        {speechOk && <button type="button" className="btn-ghost" onClick={listen} aria-label="Ask by voice" aria-pressed={listening}>{listening ? '…' : '🎤'}</button>}
        <button className="btn-primary" disabled={busy || !q.trim()}>{busy ? '…' : 'Ask'}</button>
      </form>
      <div className="mt-2 flex flex-wrap gap-2">
        {['Who is the top scorer?', "What's the score?", 'What is the run rate?', 'How many fours?', 'Who took the last wicket?'].map((s) => (
          <button key={s} className="rounded-full border border-ink-500 px-3 py-1 text-xs text-slate-300 hover:bg-ink-600" onClick={() => { setQ(s); void ask(s); }}>{s}</button>
        ))}
      </div>
      {err && <div className="mt-3"><ErrorBox message={err} /></div>}
      {res && (
        <div className="mt-3 rounded-xl bg-ink-900 p-3 text-sm" aria-live="polite">
          <p className="text-slate-400">You asked: {res.q}</p>
          <p className={`mt-1 ${res.refused ? 'text-amber-200' : 'text-emerald-100'}`}>{res.answer}</p>
        </div>
      )}
    </section>
  );
}
