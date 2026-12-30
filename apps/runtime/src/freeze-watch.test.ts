import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchForFreeze } from './freeze-watch.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Clocks that run with the timers, plus what passed while nothing ran. */
function start() {
  const base = Date.now();
  const skipped = { wall: 0, monotonic: 0 };
  const awake = vi.fn<(frozenMs: number) => void>();
  const stop = watchForFreeze(awake, {
    wall: () => Date.now() + skipped.wall,
    monotonic: () => Date.now() - base + skipped.monotonic,
  });
  return { skipped, awake, stop };
}

it.each(['wall', 'monotonic'] as const)('notices once that the %s clock jumped', (clock) => {
  const { skipped, awake } = start();
  vi.advanceTimersByTime(60_000);
  expect(awake).not.toHaveBeenCalled();
  skipped[clock] += 3_000;
  vi.advanceTimersByTime(500);
  expect(awake).toHaveBeenCalledExactlyOnceWith(3_500);
  vi.advanceTimersByTime(60_000);
  expect(awake).toHaveBeenCalledOnce();
});

it('ignores a busy moment, a clock that is set back, and everything after it was stopped', () => {
  const { skipped, awake, stop } = start();
  skipped.wall += 1_500;
  skipped.monotonic += 1_500;
  vi.advanceTimersByTime(500);
  skipped.wall -= 3_600_000;
  vi.advanceTimersByTime(1_000);
  stop();
  skipped.wall += 10_000;
  vi.advanceTimersByTime(1_000);
  expect(awake).not.toHaveBeenCalled();
});
