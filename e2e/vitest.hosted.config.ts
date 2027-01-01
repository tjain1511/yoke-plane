import { defineConfig } from 'vitest/config';

// Sessions at a real provider through an installation on the internet, started by `e2e/hosted-live.sh`.
// Billable, never part of the gate, and nothing is tried a second time.
export default defineConfig({
  test: {
    name: 'hosted',
    include: ['src/hosted/*.live.ts'],
    reporters: ['verbose'],
    testTimeout: 900_000,
    hookTimeout: 300_000,
    fileParallelism: false,
    // The tests continue one conversation, but for those of regions.
    bail: process.env['HOSTED_REGIONS'] === undefined ? 1 : 0,
    // What the support files want to know about a stack of their own. Nothing here reads the database.
    env: {
      E2E_DATABASE_URL: 'postgres://unused.invalid/unused',
      E2E_SECRET: 'unused-unused-unused',
      YOKE_IDLE_TIMEOUT_SECONDS: '120',
      YOKE_MAX_LIFETIME_SECONDS: '3600',
      YOKE_APPROVAL_TIMEOUT_SECONDS: '600',
      YOKE_JOB_POLL_SECONDS: '5',
      YOKE_CLOCK_INTERVAL_SECONDS: '15',
      YOKE_RECONCILE_INTERVAL_SECONDS: '60',
      YOKE_BOOT_TIMEOUT_SECONDS: '300',
    },
  },
});
