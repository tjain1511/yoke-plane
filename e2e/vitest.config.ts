import { defineConfig } from 'vitest/config';

const project = (name: string, groupOrder: number, limits: { maxWorkers?: number } = {}) => ({
  extends: true as const,
  test: { name, include: [`src/${name}/*.e2e.ts`], sequence: { groupOrder }, ...limits },
});

// Started by e2e/run.sh. The scenarios wait for timers most of the time, so their files run side by
// side. Those that change settings of the whole organization come after them, one file at a time, and
// what must hold after all of them is checked last.
export default defineConfig({
  test: {
    reporters: ['verbose'],
    globalSetup: ['src/support/addresses.ts'],
    testTimeout: 240_000,
    hookTimeout: 60_000,
    maxWorkers: 8,
    projects: [
      project('scenarios', 0),
      project('governance', 1, { maxWorkers: 1 }),
      project('afterwards', 2),
    ],
  },
});
