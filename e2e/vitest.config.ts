import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

const project = (name: string, groupOrder: number, limits: { maxWorkers?: number } = {}) => ({
  extends: true as const,
  test: { name, include: [`src/${name}/*.e2e.ts`], sequence: { groupOrder }, ...limits },
});

// Started by e2e/run.sh. The scenarios wait for timers most of the time, so their files run side by
// side. Those that change settings of the whole organization come after them, one file at a time, and
// what must hold after all of them is checked last. Two CPUs cannot start eight machines in the time that
// a scenario gives them.
export default defineConfig({
  test: {
    reporters: ['verbose', '../scripts/ci/no-skips.mjs'],
    globalSetup: ['src/support/addresses.ts'],
    testTimeout: 240_000,
    hookTimeout: 60_000,
    maxWorkers: Math.min(8, 2 * availableParallelism()),
    projects: [
      project('scenarios', 0),
      project('governance', 1, { maxWorkers: 1 }),
      project('afterwards', 2),
    ],
  },
});
