import type { BallDTO } from '@krikbuzz/shared';
import { pool, tx } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { metrics } from '../../lib/metrics.js';
import { getLlm, onlyAllowedNumbers } from '../../lib/llm.js';
import { BALL_SELECT, ballRowToDTO } from '../../engine/dto.js';
import { getNames } from '../../engine/roster.js';

/** Deterministic, factual commentary built only from the stored delivery. Also the fallback when the LLM is unavailable. */
export function fallbackCommentary(b: BallDTO): string {
  const tail = `${b.score.runs}/${b.score.wickets} after ${b.score.overs} overs.`;
  if (b.wicket) {
    const how = b.wicketType === 'run out' ? 'run out' : `${b.wicketType}, bowler ${b.bowler}`;
    return `OUT! ${b.dismissed ?? b.batter} is ${how}. ${tail}`;
  }
  if (b.extraType === 'wide') return `Wide from ${b.bowler}, 1 extra run. ${tail}`;
  if (b.extraType === 'noball') {
    return b.runs > 0 ? `No-ball from ${b.bowler}, and ${b.batter} hits ${b.runs} more: ${b.totalRuns} runs in all. ${tail}` : `No-ball from ${b.bowler}, 1 extra run. ${tail}`;
  }
  if (b.runs === 6) return `SIX! ${b.batter} sends ${b.bowler} over the rope. ${tail}`;
  if (b.runs === 4) return `FOUR! ${b.batter} finds the boundary off ${b.bowler}. ${tail}`;
  if (b.runs === 0) return `Dot ball. ${b.bowler} to ${b.batter}, no run. ${tail}`;
  return `${b.batter} takes ${b.runs} run${b.runs > 1 ? 's' : ''} off ${b.bowler}. ${tail}`;
}

function allowedNumbers(b: BallDTO): string[] {
  const out = new Set<string>([String(b.runs), String(b.extras), String(b.totalRuns), String(b.score.runs), String(b.score.wickets), String(b.over), String(b.ballInOver), b.score.overs]);
  for (const p of b.score.overs.split('.')) out.add(p);
  if (b.score.runRate !== null) out.add(String(b.score.runRate));
  return [...out];
}

async function llmCommentary(b: BallDTO): Promise<string | null> {
  const llm = getLlm();
  if (!llm) return null;
  const facts = {
    over: `${b.over}.${b.ballInOver}`, batter: b.batter, bowler: b.bowler, runsOffBat: b.runs, extras: b.extras, extraType: b.extraType,
    wicket: b.wicket, wicketType: b.wicketType, dismissed: b.dismissed, scoreRuns: b.score.runs, scoreWickets: b.score.wickets, overs: b.score.overs,
  };
  const text = await llm.complete({
    system: 'You are a lively cricket commentator. Write exactly ONE short line (max 25 words) describing this delivery using ONLY the facts in the JSON. Never add players, numbers or events that are not in the JSON. Plain text only, no quotes, no markdown.',
    user: JSON.stringify(facts),
    maxTokens: 80,
    temperature: 0.6,
  });
  const line = text.replace(/\s+/g, ' ').trim();
  // Validate: short, single line, only numbers from the verified facts, and it must name a player from this delivery.
  if (line.length < 8 || line.length > 220) return null;
  if (!onlyAllowedNumbers(line, allowedNumbers(b))) return null;
  const surnames = [b.batter, b.bowler].map((n) => n.split(' ').pop()!.toLowerCase());
  if (!surnames.some((s) => line.toLowerCase().includes(s))) return null;
  return line;
}

export interface CommentaryJob { matchId: string; seq: number }

/**
 * One job per ball. Retries are driven by BullMQ (exponential backoff); on the final attempt we always persist
 * the deterministic fallback so every ball ends up with commentary. Never throws on the final attempt unless the DB is down.
 */
export async function processCommentary(job: CommentaryJob, attempt: number, maxAttempts: number): Promise<'llm' | 'fallback' | 'exists'> {
  const row = (await pool.query(`${BALL_SELECT} WHERE b.match_id=$1 AND b.seq=$2`, [job.matchId, job.seq])).rows[0];
  if (!row) throw new Error(`ball ${job.matchId}#${job.seq} not found`);
  const exists = await pool.query('SELECT 1 FROM commentary WHERE match_id=$1 AND ball_seq=$2', [job.matchId, job.seq]);
  if (exists.rowCount) return 'exists'; // idempotent
  const ball = ballRowToDTO(row, await getNames());

  let text: string | null = null;
  let source: 'llm' | 'fallback' = 'fallback';
  try {
    text = await llmCommentary(ball);
    if (text) source = 'llm';
    else if (getLlm()) metrics.aiFallbacks += 1; // provider answered but failed validation
  } catch (err) {
    metrics.aiJobFailures += 1;
    logger.warn({ err: (err as Error).message, seq: job.seq, attempt }, 'commentary LLM attempt failed');
    if (attempt < maxAttempts) throw err; // let BullMQ retry with backoff
    metrics.aiFallbacks += 1;
  }
  if (!text) text = fallbackCommentary(ball);

  await tx(async (c) => {
    const ins = await c.query(
      `INSERT INTO commentary (match_id, ball_seq, text, source) VALUES ($1,$2,$3,$4) ON CONFLICT (match_id, ball_seq) DO NOTHING RETURNING created_at`,
      [job.matchId, job.seq, text, source],
    );
    if (ins.rowCount) {
      await c.query('INSERT INTO outbox_events (match_id, type, payload) VALUES ($1,$2,$3)', [
        job.matchId, 'commentary', JSON.stringify({ type: 'commentary', matchId: job.matchId, ballSeq: job.seq, text, source }),
      ]);
    }
  });
  metrics.aiJobsOk += 1;
  return source;
}

