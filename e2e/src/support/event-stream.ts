import { SessionEvent, type SessionEventType } from '@yoke/contracts';
import type { Browser } from './browser.ts';
import { until } from './settings.ts';

export type EventOf<T extends SessionEventType> = Extract<SessionEvent, { type: T }>;

/** A session's server-sent events as one browser tab receives them, each checked against the contract. */
export class EventStream {
  readonly received: { id: number; event: SessionEvent }[] = [];
  readonly #abort: AbortController;
  #failure: unknown;
  #ended = false;

  private constructor(body: ReadableStream<Uint8Array>, abort: AbortController, browser: Browser) {
    this.#abort = abort;
    this.#read(body, browser).catch((error: unknown) => {
      if (!abort.signal.aborted) this.#failure = error;
    });
  }

  /** `after` is the Last-Event-ID. Without it the stream begins with a snapshot. */
  static async open(browser: Browser, eventsPath: string, after?: number): Promise<EventStream> {
    const abort = new AbortController();
    const response = await browser.fetch(eventsPath, {
      headers: {
        accept: 'text/event-stream',
        ...(after !== undefined && { 'last-event-id': String(after) }),
      },
      signal: abort.signal,
    });
    if (!response.ok || !response.body) throw new Error(`event stream: ${String(response.status)}`);
    return new EventStream(response.body, abort, browser);
  }

  /** True once the server closed the stream. */
  get ended(): boolean {
    return this.#ended;
  }
  get ids(): number[] {
    return this.received.map(({ id }) => id);
  }
  get events(): SessionEvent[] {
    return this.received.map(({ event }) => event);
  }
  all<T extends SessionEventType>(type: T): EventOf<T>[] {
    return this.events.filter((event): event is EventOf<T> => event.type === type);
  }
  ofTurn(turnId: string): SessionEvent[] {
    return this.events.filter((event) => 'turnId' in event && event.turnId === turnId);
  }

  /** The first event of a type that matches, waiting for it if needed. */
  next<T extends SessionEventType>(
    type: T,
    limitSeconds: number,
    matches: (event: EventOf<T>) => boolean = () => true,
  ): Promise<EventOf<T>> {
    return until(`the event ${type}`, limitSeconds, () => {
      if (this.#failure !== undefined) throw new Error('the event stream broke', { cause: this.#failure });
      return this.all(type).find(matches);
    });
  }

  close(): void {
    this.#abort.abort();
  }

  async #read(body: ReadableStream<Uint8Array>, browser: Browser): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of body) {
      buffer += decoder.decode(chunk, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        browser.received.push(block);
        this.#take(block);
      }
    }
    this.#ended = true;
    if (!this.#abort.signal.aborted) throw new Error('the server ended the event stream');
  }

  #take(block: string): void {
    const field = (name: string) => new RegExp(`^${name}: ?(.*)$`, 'm').exec(block)?.[1];
    const data = field('data');
    // Comments and the retry interval carry no data.
    if (data === undefined) return;
    this.received.push({ id: Number(field('id')), event: SessionEvent.parse(JSON.parse(data)) });
  }
}
