import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{shared,server,tools}/test/**/*.test.ts'],
    globalSetup: ['server/test/global-setup.ts'],
    fileParallelism: false, // tests share one Postgres database
    testTimeout: 20000,
    env: {
      TEST_DATABASE_URL:
        process.env.TEST_DATABASE_URL ?? 'postgres://swmmo:swmmo@localhost:5432/swmmo_test',
    },
  },
});
