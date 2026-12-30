import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import type { SessionEvent, SessionEventEnvelope } from '@yoke/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Timings } from '../dependencies.ts';

/** Events after a cursor, or `gone` once the client may no longer see the session. */
export type ReadEvents = (afterSeq: number) => Promise<SessionEventEnvelope[] | 'gone'>;

export interface StreamEvent {
  seq: number;
  event: SessionEvent;
}

const frame = ({ seq, event }: StreamEvent): string =>
  `id: ${String(seq)}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

export interface EventStreamOptions {
  response: ServerResponse;
  read: ReadEvents;
  afterSeq: number;
  timings: Timings;
  log: FastifyBaseLogger;
  onClose: () => void;
}

/**
 * One browser's server-sent event stream. It pulls from the database only after the client took what
 * was sent before, so a slow client costs at most one batch of memory, and then its connection.
 */
export class EventStream {
  readonly #options: EventStreamOptions;
  readonly #timers: NodeJS.Timeout[];
  #afterSeq: number;
  #due = false;
  #running = false;
  #open = true;

  constructor(options: EventStreamOptions) {
    this.#options = options;
    this.#afterSeq = options.afterSeq;
    const { response, timings } = options;
    this.#timers = [
      setInterval(() => {
        // Skipped while the client is behind: it is being sent data, or is about to be dropped.
        if (!response.writableNeedDrain) response.write(': keep-alive\n\n');
      }, timings.streamHeartbeatMs),
      setInterval(() => {
        this.wake();
      }, timings.pollMs),
    ];
    response.on('close', () => {
      this.#open = false;
      for (const timer of this.#timers) clearInterval(timer);
      options.onClose();
    });
    response.on('error', (error) => {
      options.log.debug({ err: error }, 'event stream failed');
    });
  }

  /** Sends the headers and, when given, the first event. */
  start(first?: StreamEvent): void {
    const { response } = this.#options;
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      // Tells nginx not to hold events back.
      'x-accel-buffering': 'no',
    });
    response.write(`retry: 1000\n\n${first ? frame(first) : ''}`);
    this.wake();
  }

  /** There may be new events. */
  wake(): void {
    this.#due = true;
    if (!this.#running) void this.#run();
  }

  end(): void {
    if (this.#open) this.#options.response.end();
  }

  async #run(): Promise<void> {
    this.#running = true;
    try {
      while (this.#due && this.#open) {
        this.#due = false;
        if (!(await this.#drained())) return;
        const events = await this.#options.read(this.#afterSeq);
        if (events === 'gone') {
          this.end();
          return;
        }
        const last = events.at(-1);
        if (!last || !this.#isOpen()) continue;
        this.#options.response.write(events.map(frame).join(''));
        this.#afterSeq = last.seq;
        // There may be another batch.
        this.#due = true;
      }
    } catch (error) {
      // The next poll tries again.
      this.#options.log.warn({ err: error }, 'could not read session events');
    } finally {
      this.#running = false;
    }
  }

  /** Changes while `#run` awaits, which the compiler cannot see through the field itself. */
  #isOpen(): boolean {
    return this.#open;
  }

  /** Waits until the client took everything. Drops it and returns false when that takes too long. */
  async #drained(): Promise<boolean> {
    const { response, timings, log } = this.#options;
    if (!response.writableNeedDrain) return true;
    try {
      await once(response, 'drain', { signal: AbortSignal.timeout(timings.streamDrainMs) });
      return true;
    } catch {
      log.info('dropped an event stream whose client does not keep up');
      response.destroy();
      return false;
    }
  }
}
