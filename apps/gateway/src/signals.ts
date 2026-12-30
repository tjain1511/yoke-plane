/** Wakes whoever waits for something to happen in a session. */
export class SessionSignals {
  readonly #waiting = new Map<string, Set<() => void>>();

  /** `payload` of the session events channel: `<sessionId>:<seq>`. */
  notified(payload: string): void {
    const [sessionId = ''] = payload.split(':', 1);
    for (const wake of this.#waiting.get(sessionId) ?? []) wake();
  }
  /** After a reconnect, when notifications may have been missed. */
  wakeAll(): void {
    for (const waiting of this.#waiting.values()) for (const wake of waiting) wake();
  }

  /**
   * Resolves at the next notification, after `limitMs`, or when `signal` aborts. Call it before
   * reading the state that is waited for, so that no change falls in between.
   */
  next(sessionId: string, limitMs: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const waiting = this.#waiting.get(sessionId) ?? new Set();
      this.#waiting.set(sessionId, waiting);
      const wake = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', wake);
        waiting.delete(wake);
        if (waiting.size === 0) this.#waiting.delete(sessionId);
        resolve();
      };
      const timer = setTimeout(wake, limitMs);
      waiting.add(wake);
      signal.addEventListener('abort', wake);
      if (signal.aborted) wake();
    });
  }
}
