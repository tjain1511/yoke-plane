import type { TurnEvent } from '@yoke/contracts';

const MASK = '[redacted]';
/** Shorter values, such as `1` or `true`, would blank out ordinary text. */
const MIN_LENGTH = 6;

/**
 * Replaces known secret values. This is the last line of defence: nothing should pass a secret
 * here in the first place. A value split over two streamed deltas is not recognised.
 */
export class Redactor {
  readonly #values = new Map<string, string[]>();

  /** Values stay known until `forget(owner)`. */
  remember(owner: string, values: Iterable<string>): void {
    this.#values.set(
      owner,
      [...values].filter((value) => value.length >= MIN_LENGTH),
    );
  }
  /** Adds to what is known already: older values may still be in use. */
  add(owner: string, values: Iterable<string>): void {
    this.remember(owner, new Set([...(this.#values.get(owner) ?? []), ...values]));
  }
  forget(owner: string): void {
    this.#values.delete(owner);
  }

  /** Also finds values as they appear inside JSON text, where some characters are escaped. */
  text(input: string): string {
    let output = input;
    for (const value of this.#longestFirst()) {
      output = output.replaceAll(JSON.stringify(value).slice(1, -1), MASK).replaceAll(value, MASK);
    }
    return output;
  }

  event(event: TurnEvent): TurnEvent {
    return { ...(this.#deep(event) as TurnEvent), type: event.type } as TurnEvent;
  }

  /** Any other value that leaves the machine. */
  value<T>(value: T): T {
    return this.#deep(value) as T;
  }

  /** The longest value, in bytes. Around a part of a file, that much more is needed to find all of them. */
  get longest(): number {
    return Math.max(0, ...[...this.#values.values()].flat().map((value) => Buffer.byteLength(value)));
  }

  /** Overwrites the values in a file, whatever kind of file it is. Its length stays the same. */
  bytes(content: Buffer): void {
    for (const value of this.#longestFirst()) {
      const secret = Buffer.from(value);
      for (let at = content.indexOf(secret); at !== -1; at = content.indexOf(secret, at + secret.length)) {
        content.fill('*', at, at + secret.length);
      }
    }
  }

  /** So that a secret that contains another one goes whole. */
  #longestFirst(): string[] {
    return [...this.#values.values()].flat().sort((a, b) => b.length - a.length);
  }

  #deep(value: unknown): unknown {
    if (typeof value === 'string') return this.text(value);
    if (Array.isArray(value)) return value.map((item) => this.#deep(item));
    if (typeof value === 'object' && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [this.text(key), this.#deep(item)]),
      );
    }
    return value;
  }
}
