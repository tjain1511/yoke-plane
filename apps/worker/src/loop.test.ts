import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startLoop } from './loop.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('is healthy only while ticks keep succeeding, recovers, and stops', async () => {
  let healthy = true;
  const tick = vi.fn(() => (healthy ? Promise.resolve() : Promise.reject(new Error('database down'))));
  const onError = vi.fn();
  const loop = startLoop({ intervalMs: 10_000, tick, onError });

  expect(loop.health()).toEqual({ ok: false, lastSuccessAt: null });
  await vi.advanceTimersByTimeAsync(0);
  expect(loop.health().ok).toBe(true);

  healthy = false;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(loop.health().ok).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(loop.health().ok).toBe(false);
  expect(onError).toHaveBeenCalledTimes(4);

  healthy = true;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(loop.health().ok).toBe(true);

  await loop.stop();
  const ticks = tick.mock.calls.length;
  loop.wake();
  await vi.advanceTimersByTimeAsync(100_000);
  expect(tick).toHaveBeenCalledTimes(ticks);
});

it('wakes early, never overlaps, and remembers a wake during a tick', async () => {
  let running = 0;
  let most = 0;
  const tick = vi.fn(async () => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 100));
    running--;
  });
  const loop = startLoop({ intervalMs: 60_000, tick, onError: vi.fn() });
  loop.wake();
  loop.wake();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(tick).toHaveBeenCalledTimes(2);
  loop.wake();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(tick).toHaveBeenCalledTimes(3);
  expect(most).toBe(1);
  await loop.stop();
});

it('retries a slow loop sooner after a failure', async () => {
  const tick = vi.fn(() => Promise.resolve()).mockRejectedValueOnce(new Error('not yet'));
  const loop = startLoop({ intervalMs: 86_400_000, tick, onError: vi.fn() });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(tick).toHaveBeenCalledTimes(2);
  expect(loop.health().ok).toBe(true);
  await loop.stop();
});
