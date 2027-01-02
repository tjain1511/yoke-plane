import process from 'node:process';
import * as fc from 'fast-check';
import { vi } from 'vitest';

/**
 * Property tests get `fc` from here, never from the package, so that all of them have the same seed: a run in
 * CI says the same about a commit every time. A failure prints its seed and path, with which it can be played
 * again. To look for new cases: YOKE_PROPERTY_SEED=random, and YOKE_PROPERTY_RUNS for more of them.
 */
const RUNS = Number(process.env['YOKE_PROPERTY_RUNS'] ?? 100);
const seed = process.env['YOKE_PROPERTY_SEED'] ?? '20270102';
fc.configureGlobal({
  seed: seed === 'random' ? Date.now() ^ (Math.random() * 2 ** 32) : Number(seed),
  numRuns: RUNS,
});

// Most take milliseconds. On a busy computer the slowest of them would not be done in five seconds, and how
// busy it is says nothing about the property.
vi.setConfig({ testTimeout: 60_000 });

/** For a property that needs more cases than the others to say something, or that is slow: a share of them. */
export const runs = (share: number) => ({ numRuns: Math.ceil(RUNS * share) });

export { fc };
