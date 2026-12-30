export interface LoopOptions {
  intervalMs: number;
  /** Ticks never overlap. A rejection counts as a missed tick. */
  tick: () => Promise<unknown>;
  onError: (error: unknown) => void;
}

export interface LoopHealth {
  ok: boolean;
  lastSuccessAt: string | null;
}

export interface Loop {
  /** Runs a tick now, or right after the one in progress. */
  wake: () => void;
  /** Ok while a tick has succeeded within the last three intervals. */
  health: () => LoopHealth;
  /** Waits for a tick in progress. */
  stop: () => Promise<void>;
}

const MAX_RETRY_MS = 60_000;
const MIN_TOLERANCE_MS = 15_000;

export function startLoop({ intervalMs, tick, onError }: LoopOptions): Loop {
  let lastSuccess: number | null = null;
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let again = false;
  let stopped = false;

  const run = async (): Promise<void> => {
    running = true;
    let delay = intervalMs;
    try {
      await tick();
      lastSuccess = Date.now();
    } catch (error) {
      onError(error);
      delay = Math.min(intervalMs, MAX_RETRY_MS);
    }
    running = false;
    if (!stopped) timer = setTimeout(start, again ? 0 : delay);
  };
  const start = () => {
    again = false;
    current = run();
  };
  let current = run();

  return {
    wake: () => {
      if (stopped) return;
      if (running) {
        again = true;
        return;
      }
      clearTimeout(timer);
      start();
    },
    health: () => ({
      ok: lastSuccess !== null && Date.now() - lastSuccess <= Math.max(intervalMs * 3, MIN_TOLERANCE_MS),
      lastSuccessAt: lastSuccess === null ? null : new Date(lastSuccess).toISOString(),
    }),
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      return current;
    },
  };
}
