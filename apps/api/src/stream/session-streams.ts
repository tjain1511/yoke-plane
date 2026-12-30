import type { EventStream } from './event-stream.ts';

/** The event streams open in this process, by session. */
export class SessionStreams {
  readonly #streams = new Map<string, Set<EventStream>>();

  add(sessionId: string, stream: EventStream): void {
    const streams = this.#streams.get(sessionId) ?? new Set();
    this.#streams.set(sessionId, streams.add(stream));
  }

  remove(sessionId: string, stream: EventStream): void {
    const streams = this.#streams.get(sessionId);
    if (streams?.delete(stream) && streams.size === 0) this.#streams.delete(sessionId);
  }

  /** Takes the payload of a notification on `SESSION_EVENTS_CHANNEL`. */
  notified(payload: string): void {
    const [sessionId = ''] = payload.split(':', 1);
    for (const stream of this.#streams.get(sessionId) ?? []) stream.wake();
  }

  wakeAll(): void {
    for (const stream of this.#all()) stream.wake();
  }

  closeAll(): void {
    for (const stream of this.#all()) stream.end();
  }

  #all(): EventStream[] {
    return [...this.#streams.values()].flatMap((streams) => [...streams]);
  }
}
