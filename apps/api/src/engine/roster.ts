import type { Queryable } from '../db/pool.js';
import { pool } from '../db/pool.js';

let names = new Map<number, string>();
let loadedAt = 0;

/** Player id -> name. Players are effectively static, so cache and refresh on miss. */
export async function getNames(q: Queryable = pool, force = false): Promise<Map<number, string>> {
  if (force || names.size === 0 || Date.now() - loadedAt > 60_000) {
    const r = await q.query('SELECT id, name FROM players');
    names = new Map(r.rows.map((x) => [x.id as number, x.name as string]));
    loadedAt = Date.now();
  }
  return names;
}
export function resetNamesCache() { names = new Map(); loadedAt = 0; }

export interface TeamRoster { battingOrder: number[]; bowlers: number[] }

export async function getTeamRoster(q: Queryable, matchId: string, team: string): Promise<TeamRoster> {
  const r = await q.query(
    'SELECT player_id, batting_order, is_bowler FROM match_players WHERE match_id=$1 AND team=$2 ORDER BY batting_order',
    [matchId, team],
  );
  const battingOrder = r.rows.map((x) => x.player_id as number);
  const bowlers = r.rows.filter((x) => x.is_bowler).map((x) => x.player_id as number);
  return { battingOrder, bowlers: bowlers.length >= 2 ? bowlers : battingOrder.slice(-5) };
}
