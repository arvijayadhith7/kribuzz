import pg from 'pg';

// Creates a clean krikbuzz_test database for every run (the dev database is never touched).
export default async function setup() {
  const admin = new pg.Client({ connectionString: 'postgres://krik:krik@127.0.0.1:5432/postgres' });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS krikbuzz_test WITH (FORCE)');
  await admin.query('CREATE DATABASE krikbuzz_test');
  await admin.end();
  process.env.DATABASE_URL = 'postgres://krik:krik@127.0.0.1:5432/krikbuzz_test';
  process.env.NODE_ENV = 'test';
  process.env.BCRYPT_ROUNDS = '4';
  const { seed } = await import('../../apps/api/src/db/seed.js');
  const { pool } = await import('../../apps/api/src/db/pool.js');
  await seed({ quiet: true });
  await pool.end();
}
