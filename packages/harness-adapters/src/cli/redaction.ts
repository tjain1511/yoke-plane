import type { HarnessEvent } from '@yoke/contracts';
import { parseObject } from './json-lines.ts';

const MASK = '[redacted]';
/** Shorter values, such as `1` or `true`, would blank out ordinary text. */
const MIN_VALUE_LENGTH = 6;
/** Strings inside a JSON credential: long enough for tokens, not for `chatgpt` or `Bearer`. */
const MIN_NESTED_LENGTH = 16;

/**
 * Fields of a JSON credential that identify an account but give no access, by variable name, as dotted
 * paths. Every other field counts as secret, so one that a CLI adds later is covered.
 */
export type LoginIdentifiers = Readonly<Record<string, readonly string[]>>;

/** The secrets in `secretEnv`. A JSON credential counts as the strings inside it. */
export function secretValues(
  secretEnv: Readonly<Record<string, string>>,
  identifiers: LoginIdentifiers = {},
): string[] {
  return Object.entries(secretEnv).flatMap(([name, value]) => {
    const credential = parseObject(value);
    if (!credential) return value.length >= MIN_VALUE_LENGTH ? [value] : [];
    return strings(credential)
      .filter(({ path, text }) => text.length >= MIN_NESTED_LENGTH && !identifiers[name]?.includes(path))
      .map(({ text }) => text);
  });
}

/**
 * Removes a turn's secrets from everything an adapter emits. It also knows the tokens inside a JSON
 * credential, and recognises a secret that is split over streamed deltas.
 */
export class SecretFilter {
  readonly #secrets: string[];
  #held = '';

  constructor(
    secretEnv: Readonly<Record<string, string>>,
    identifiers: LoginIdentifiers = {},
    others: readonly string[] = [],
  ) {
    const whole = [...Object.values(secretEnv), ...others].filter(
      (value) => value.length >= MIN_VALUE_LENGTH,
    );
    const found = new Set([...whole, ...secretValues(secretEnv, identifiers)]);
    // As they appear inside JSON text too. Longest first, so a secret containing another goes whole.
    for (const value of [...found]) found.add(JSON.stringify(value).slice(1, -1));
    this.#secrets = [...found].sort((a, b) => b.length - a.length);
  }

  text(input: string): string {
    return this.#secrets.reduce((text, secret) => text.replaceAll(secret, MASK), input);
  }

  event(event: HarnessEvent): HarnessEvent {
    return { ...(this.#deep(event) as HarnessEvent), type: event.type } as HarnessEvent;
  }

  /** Text that is safe to stream now. An ending that may be the start of a secret is held back. */
  delta(input: string): string {
    const text = this.#held + input;
    let hold = 0;
    for (const secret of this.#secrets) {
      let length = Math.min(secret.length - 1, text.length);
      while (length > hold && !text.endsWith(secret.slice(0, length))) length--;
      hold = Math.max(hold, length);
    }
    const end = this.#wholeSecrets(text, text.length - hold);
    this.#held = text.slice(end);
    return this.text(text.slice(0, end));
  }

  /** What `delta` still held back, once the message is complete. */
  flush(): string {
    const held = this.text(this.#held);
    this.#held = '';
    return held;
  }

  /** The last place up to `end` at which a cut goes through no secret. */
  #wholeSecrets(text: string, end: number): number {
    for (const secret of this.#secrets) {
      const at = text.indexOf(secret, Math.max(0, end - secret.length + 1));
      if (at !== -1 && at < end) return this.#wholeSecrets(text, at);
    }
    return end;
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

function strings(value: unknown, path = ''): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) => strings(item, path ? `${path}.${key}` : key));
}
