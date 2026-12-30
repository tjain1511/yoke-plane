import { defineConfig } from 'vitest/config';

// Real vendor CLIs through the whole product, started by `e2e/run.sh --live-harness`. Uses the plans
// of the operator's logins, so it is never part of the gate, and nothing is tried a second time.
export default defineConfig({
  test: {
    name: 'harness',
    include: ['src/harness/*.live.ts'],
    reporters: ['verbose'],
    globalSetup: ['src/support/addresses.ts'],
    testTimeout: 300_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    // The tests of one file continue one conversation.
    bail: 1,
  },
});
