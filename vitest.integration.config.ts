import { defineConfig } from 'vitest/config';

// Needs a PostgreSQL server in TEST_DATABASE_URL. Each test file creates its own database.
export default defineConfig({
  test: {
    include: ['{apps,packages}/*/src/**/*.integration.test.ts'],
    reporters: ['verbose', './scripts/ci/no-skips.mjs'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
