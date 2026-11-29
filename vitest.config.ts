import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        // Server integration tests run against a real Postgres (DATABASE_URL_TEST, or the local
        // default from drizzle.config.ts). They share one database, so they must not run in parallel.
        test: {
          name: 'server',
          include: ['test/**/*.test.ts'],
          environment: 'node',
          globals: false,
          fileParallelism: false,
          pool: 'forks',
          globalSetup: ['./test/globalSetup.ts'],
          setupFiles: ['./test/setup.ts'],
          hookTimeout: 30_000,
          testTimeout: 30_000,
        },
      },
      {
        // Frontend unit/component tests: jsdom, no database. Run on their own with `npm run test:web`.
        test: {
          name: 'web',
          include: ['src/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
          globals: false,
          setupFiles: ['./src/test/setup.ts'],
        },
      },
    ],
  },
});
