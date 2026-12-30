import { SessionEvent, type SessionEventType } from '@yoke/contracts';
import { type TestBrowser, until } from './api.ts';

export interface ReceivedEvent {
  id: number;
  event: SessionEvent;
}

/** Reads a session's event stream as a browser does, checking every event against the contract. */
export class TestEventSource {
  readonly received: ReceivedEvent[] = [];
  comments = 0;
  ended = false;
  readonly #abort: AbortController;

  private constructor(body: ReadableStream<Uint8Array>, abort: AbortController) {
    this.#abort = abort;
    void this.#read(body)
      .catch(() => undefined)
      .finally(() => {
        this.ended = true;
      });
  }

  static async open(browser: TestBrowser, sessionId: string, lastEventId?: number): Promise<TestEventSource> {
    const abort = new AbortController();
    const response = await fetch(`${browser.url}/api/v1/orgs/acme/sessions/${sessionId}/events`, {
      headers: {
        accept: 'text/event-stream',
        ...browser.credentials,
        ...(lastEventId !== undefined && { 'last-event-id': String(lastEventId) }),
      },
      signal: abort.signal,
    });
    if (response.status !== 200 || !response.body) throw new Error(`stream: ${String(response.status)}`);
    if (!response.headers.get('content-type')?.startsWith('text/event-stream')) throw new Error('not SSE');
    return new TestEventSource(response.body, abort);
  }

  get types(): SessionEventType[] {
    return this.received.map(({ event }) => event.type);
  }

  /** The first event of a type, waiting for it if needed. */
  waitFor<T extends SessionEventType>(type: T): Promise<Extract<SessionEvent, { type: T }>> {
    return until(
      () =>
        this.received
          .map(({ event }) => event)
          .find((e): e is Extract<SessionEvent, { type: T }> => e.type === type),
      `event ${type}; got ${this.types.join(', ')}`,
    );
  }

  close(): void {
    this.#abort.abort();
  }

  async #read(body: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of body) {
      buffer += decoder.decode(chunk, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';
      for (const block of blocks) this.#take(block);
    }
  }

  #take(block: string): void {
    const fields = new Map(
      block.split('\n').map((line): [string, string] => {
        const at = line.indexOf(':');
        return [line.slice(0, at), line.slice(at + 1).trimStart()];
      }),
    );
    if (fields.has('')) this.comments++;
    const data = fields.get('data');
    if (data === undefined) return;
    const event = SessionEvent.parse(JSON.parse(data));
    if (fields.get('event') !== event.type) throw new Error('event name and payload differ');
    this.received.push({ id: Number(fields.get('id')), event });
  }
}
