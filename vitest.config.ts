import { configDefaults, defineConfig } from 'vitest/config';

const exclude = [...configDefaults.exclude, '**/*.integration.test.ts', '**/*.live.test.ts'];

// The reporter is fixed so output does not depend on whether a terminal is attached.
export default defineConfig({
  test: {
    reporters: ['verbose', './scripts/ci/no-skips.mjs'],
    projects: [
      { test: { name: 'unit', include: ['{apps,packages}/*/src/**/*.test.ts'], exclude } },
      {
        // Component tests are the .test.tsx files.
        test: {
          name: 'component',
          include: ['{apps,packages}/*/src/**/*.test.tsx'],
          exclude,
          environment: 'jsdom',
          setupFiles: ['packages/ui/src/testing/setup.ts'],
          testTimeout: 20_000,
        },
      },
    ],
  },
});
