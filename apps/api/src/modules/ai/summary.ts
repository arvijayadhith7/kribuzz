import { pool, tx } from '../../db/pool.js';
import { getLlm, onlyAllowedNumbers, numbersIn } from '../../lib/llm.js';
import { logger } from '../../lib/logger.js';
import { loadMatchFacts, type InningsFacts } from './facts.js';

export function deterministicHighlights(i: InningsFacts): string[] {
  const sc = i.scorecard;
  const batters = sc.batting.filter((b) => b.balls > 0).sort((a, b) => b.runs - a.runs || a.balls - b.balls);
  const topBat = batters[0];
  const line1 = topBat
    ? `${topBat.name} top-scored with ${topBat.runs} off ${topBat.balls} balls (${topBat.fours} fours, ${topBat.sixes} sixes).`
    : `${i.battingTeam} did not get a batter to score.`;

  const bowlers = [...sc.bowling].sort((a, b) => b.wickets - a.wickets || (a.economy ?? 99) - (b.economy ?? 99));
  const tb = bowlers[0];
  const line2 = !tb
    ? `${i.bowlingTeam} bowled no deliveries.`
    : tb.wickets > 0
      ? `${tb.name} was the pick of the bowlers with ${tb.wickets} wicket${tb.wickets > 1 ? 's' : ''} for ${tb.runs} in ${tb.overs} overs.`
      : `${tb.name} was the most economical bowler, conceding ${tb.runs} in ${tb.overs} overs.`;

  const t = sc.total;
  const line3 = `${i.battingTeam} finished on ${t.runs}/${t.wickets} in ${t.overs} overs (run rate ${t.runRate?.toFixed(2) ?? 'n/a'}), including ${sc.extras.total} extras.`;
  return [line1, line2, line3];
}

async function llmHighlights(i: InningsFacts, base: string[]): Promise<string[] | null> {
  const llm = getLlm();
  if (!llm) return null;
  const out = await llm.complete({
    system: 'You write exactly three short, factual innings highlights for a cricket fan. Use ONLY the VERIFIED lines provided: never add numbers, names or events. Reply as JSON: {"highlights":[string,string,string]}.',
    user: `VERIFIED:\n${base.map((l, n) => `${n + 1}. ${l}`).join('\n')}`,
    maxTokens: 220, temperature: 0.4, json: true, timeoutMs: 5000,
  });
  const arr = JSON.parse(out)?.highlights;
  if (!Array.isArray(arr) || arr.length !== 3 || !arr.every((x) => typeof x === 'string' && x.length > 5 && x.length < 260)) return null;
  const allowed = base.flatMap((l) => numbersIn(l));
  return arr.every((x: string) => onlyAllowedNumbers(x, allowed)) ? arr : null;
}

/** Idempotent per (innings, data version): re-running for the same data is a cache hit. */
export async function processSummary(job: { matchId: string; inningsId: string; dataVersion: number }): Promise<'cached' | 'llm' | 'verified'> {
  const hit = await pool.query('SELECT 1 FROM innings_summaries WHERE innings_id=$1 AND data_version=$2', [job.inningsId, job.dataVersion]);
  if (hit.rowCount) return 'cached';
  const cyc = (await pool.query('SELECT cycle FROM innings WHERE id=$1', [job.inningsId])).rows[0]?.cycle;
  const facts = await loadMatchFacts(job.matchId, cyc);
  const inn = facts?.innings.find((i) => i.id === job.inningsId);
  if (!inn) throw new Error('innings not found');
  const base = deterministicHighlights(inn);
  let highlights = base;
  let source: 'llm' | 'verified' = 'verified';
  try {
    const polished = await llmHighlights(inn, base);
    if (polished) { highlights = polished; source = 'llm'; }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'summary: LLM unavailable, using verified highlights');
  }
  await tx(async (c) => {
    const ins = await c.query(
      `INSERT INTO innings_summaries (match_id, innings_id, data_version, highlights, source) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (innings_id, data_version) DO NOTHING RETURNING id`,
      [job.matchId, job.inningsId, job.dataVersion, JSON.stringify(highlights), source],
    );
    if (ins.rowCount) {
      await c.query('INSERT INTO outbox_events (match_id, type, payload) VALUES ($1,$2,$3)', [
        job.matchId, 'innings_summary', JSON.stringify({ type: 'innings_summary', matchId: job.matchId, inningsId: job.inningsId, highlights }),
      ]);
    }
  });
  return source;
}
