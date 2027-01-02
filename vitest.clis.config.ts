import { configDefaults, defineConfig } from 'vitest/config';

// The real programs of the vendors with a stand-in for the model: no account, no budget and no network, only the
// image with the programs in it (deploy/containers/Containerfile.harness-live, the `clis` service). The files run
// side by side: each has homes and stand-ins of its own.
export default defineConfig({
  test: {
    name: 'clis',
    include: ['{packages/harness-adapters,apps/sign-in}/src/**/*.live.test.ts'],
    // Real models: vitest.live.config.ts.
    exclude: [...configDefaults.exclude, '**/harnesses.live.test.ts'],
    reporters: ['verbose', './scripts/ci/no-skips.mjs'],
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
});
