import { defineConfig } from 'vitest/config';

// Billable or plan-limited: real providers and real vendor CLIs. Never part of the gate. Runs one
// file and one test at a time. The `live` service runs the provider tests; the `harness-live`
// image holds only the harness adapters, so only their file matches there.
export default defineConfig({
  test: {
    name: 'live',
    include: ['{apps,packages}/*/src/**/*.live.test.ts'],
    reporters: ['verbose'],
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 300_000,
  },
});
