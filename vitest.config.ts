import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/{unit,integration,contract}/**/*.test.ts'],
    globalSetup: ['tests/helpers/globalSetup.ts'],
    fileParallelism: false, // integration files share one PostgreSQL test database
    testTimeout: 30_000,
    hookTimeout: 30_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://krik:krik@127.0.0.1:5432/krikbuzz_test',
      REDIS_URL: 'redis://127.0.0.1:6379/1',
      JWT_SECRET: 'test-secret-test-secret-123456',
      SIMULATOR_ENABLED: 'false',
      EMBED_WORKERS: 'false',
      BCRYPT_ROUNDS: '4',
      MAX_OVERS: '5',
      GROQ_API_KEY: '',
      FRONTEND_URL: 'http://localhost:3000',
    },
  },
});
