import type { HarnessEvent } from '@yoke/contracts';

/** Hands events from a CLI's callbacks to the generator that yields them. */
export class EventQueue {
  readonly #events: HarnessEvent[] = [];
  #closed = false;
  #onChange: (() => void) | undefined;
  #onRoom: (() => void) | undefined;

  push(event: HarnessEvent): void {
    if (this.#closed) return;
    this.#events.push(event);
    this.#onChange?.();
  }

  close(): void {
    this.#closed = true;
    this.#onChange?.();
    this.#onRoom?.();
  }

  /** Resolves when fewer than `limit` events wait, so a slow consumer slows the CLI down. */
  async room(limit: number): Promise<void> {
    while (this.#events.length >= limit && !this.#closed) {
      await new Promise<void>((resolve) => {
        this.#onRoom = resolve;
      });
    }
  }

  async *drain(): AsyncGenerator<HarnessEvent> {
    for (;;) {
      const event = this.#events.shift();
      if (event) {
        this.#onRoom?.();
        yield event;
      } else if (this.#closed) {
        return;
      } else {
        await new Promise<void>((resolve) => {
          this.#onChange = resolve;
        });
      }
    }
  }
}
