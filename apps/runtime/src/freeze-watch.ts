const LOOK_EVERY_MS = 500;
/** More than a busy process loses, less than the shortest pause seen at a provider (3.1 s on Daytona). */
const FREEZE_MS = 2_000;

export interface Clocks {
  wall: () => number;
  monotonic: () => number;
}

const realClocks: Clocks = { wall: () => Date.now(), monotonic: () => performance.now() };

/**
 * Calls `onAwake` when this machine was frozen and continues, which nobody tells it: far more time
 * passed between two looks than should have. Either clock counts, because a guest's monotonic clock may
 * stand still while it is frozen. A clock that is set forward looks the same. Returns how to stop.
 */
export function watchForFreeze(onAwake: (frozenMs: number) => void, clocks: Clocks = realClocks): () => void {
  let wall = clocks.wall();
  let monotonic = clocks.monotonic();
  const timer = setInterval(() => {
    const passed = Math.max(clocks.wall() - wall, clocks.monotonic() - monotonic);
    wall = clocks.wall();
    monotonic = clocks.monotonic();
    if (passed > LOOK_EVERY_MS + FREEZE_MS) onAwake(Math.round(passed));
  }, LOOK_EVERY_MS);
  return () => {
    clearInterval(timer);
  };
}
