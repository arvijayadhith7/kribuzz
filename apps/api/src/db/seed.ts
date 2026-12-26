import bcrypt from 'bcryptjs';
import { pool } from './pool.js';
import { env } from '../config/env.js';
import { migrate } from './migrate.js';
import { initMatchInnings } from '../engine/commit.js';

const TEAM_A = 'Mumbai Meteors';
const TEAM_B = 'Delhi Dynamos';
// Fictional players (no real people).
const A = ['Arjun Rao', 'Vikram Sethi', 'Rohan Kulkarni', 'Imran Qadri', 'Dev Malhotra', 'Siddharth Nair', 'Kabir Anand', 'Yash Bhosle', 'Tanmay Joshi', 'Harsh Vora', 'Neel Pathak'];
const B = ['Aarav Khanna', 'Rahul Verma', 'Zaheer Mir', 'Kunal Bedi', 'Mohit Chauhan', 'Ishaan Dhillon', 'Pranav Saxena', 'Lakshya Tomar', 'Nitin Rawat', 'Sameer Gill', 'Varun Bisht'];

export async function seed(opts: { quiet?: boolean } = {}) {
  await migrate();
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const have = await c.query('SELECT 1 FROM matches WHERE id=$1', ['demo']);
    if (!have.rowCount) {
      await c.query(`INSERT INTO matches (id, team_a, team_b, max_overs) VALUES ('demo', $1, $2, $3)`, [TEAM_A, TEAM_B, env.MAX_OVERS]);
      for (const [team, list] of [[TEAM_A, A], [TEAM_B, B]] as const) {
        for (let i = 0; i < list.length; i++) {
          const role = i >= 6 ? 'bowler' : i >= 4 ? 'allrounder' : 'batter';
          const p = await c.query('INSERT INTO players (name, role) VALUES ($1,$2) RETURNING id', [list[i], role]);
          // The last five in the order are the bowling attack (rotated over by over, never twice in a row).
          await c.query('INSERT INTO match_players (match_id, player_id, team, batting_order, is_bowler) VALUES ($1,$2,$3,$4,$5)',
            ['demo', p.rows[0].id, team, i + 1, i >= 6]);
        }
      }
    }
    const email = env.ADMIN_EMAIL.toLowerCase();
    const adminPw = env.ADMIN_PASSWORD ?? (env.NODE_ENV === 'production' ? '' : 'admin12345');
    if (adminPw) {
      const hash = await bcrypt.hash(adminPw, env.BCRYPT_ROUNDS);
      await c.query(
        `INSERT INTO users (email, name, password_hash, role) VALUES ($1,'Admin',$2,'admin')
         ON CONFLICT ((lower(email))) DO UPDATE SET role='admin'`,
        [email, hash],
      );
    }
    await c.query('COMMIT');
    await initMatchInnings('demo'); // current innings always exists, so fans can predict over 1 before the first ball
    if (!opts.quiet) console.log(`seeded demo match; admin: ${email}${env.ADMIN_PASSWORD ? '' : env.NODE_ENV === 'production' ? ' (no ADMIN_PASSWORD set: admin not provisioned)' : ' / admin12345 (dev default)'}`);
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) {
  seed().then(() => pool.end()).catch((e) => { console.error(e); process.exit(1); });
}
