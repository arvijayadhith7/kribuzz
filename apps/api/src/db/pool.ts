import pg from 'pg';
import { env } from '../config/env.js';

// bigint (int8) -> number. Sequences and counters stay far below 2^53.
pg.types.setTypeParser(20, (v) => parseInt(v, 10));

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 20, idleTimeoutMillis: 30_000 });
pool.on('error', () => { /* idle client errors must not crash the process */ });

export type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>;

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (err) {
    try { await c.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    c.release();
  }
}
