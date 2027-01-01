import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MachineBrowser } from '@yoke/contracts';

/** A command of the agent waits no longer. Harnesses give up on commands after two minutes. */
export const WAIT_MS = 90_000;
const MAX_TEXT = 300;

/** What a command hears after it waited: `free` to go on, `held` to come back later. */
export type Turnout = 'free' | 'held';

/**
 * Who has the browser of the desktop: the agent, or a person who took it. It is a courtesy between the two
 * and no lock. Both are the same user of this machine (ADR 0052).
 */
export class SharedBrowser {
  readonly #waitMs: number;
  readonly #listeners = new Set<() => void>();
  /** The connections of people who took it. */
  readonly #holders = new Set<object>();
  /** Commands used it since a person last had it, in this turn or just now. */
  #driving = false;
  #asked: MachineBrowser['asked'] = null;
  #opened: MachineBrowser['opened'] = null;
  /** What a person did while the agent was not listening. */
  #done: string | undefined;

  constructor(waitMs = WAIT_MS) {
    this.#waitMs = waitMs;
  }

  get state(): MachineBrowser {
    return { held: this.#holders.size > 0, driving: this.#driving, asked: this.#asked, opened: this.#opened };
  }

  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /** Somebody at the desktop takes it. */
  take(holder: object): void {
    if (this.#holders.has(holder)) return;
    this.#holders.add(holder);
    this.#driving = false;
    this.#changed();
  }

  /** They give it back. What the agent asked for is done then, also when they never took it. */
  handBack(holder: object): void {
    const held = this.#holders.delete(holder);
    if (!held && this.#asked === null) return;
    this.#finish();
    this.#changed();
  }

  /** Their connection is gone. Who had it has done what they wanted. */
  leave(holder: object): void {
    if (this.#holders.has(holder)) this.handBack(holder);
  }

  /** A program opened a link. Only the host is kept. */
  opened(url: string): void {
    const site = URL.canParse(url) ? new URL(url).host.slice(0, MAX_TEXT) : '';
    this.#opened = { id: randomUUID(), site, at: new Date().toISOString() };
    this.#changed();
  }

  /** Before each command of the agent. */
  async free(): Promise<Turnout> {
    await this.#until(() => this.#holders.size === 0);
    return this.#holders.size === 0 ? 'free' : 'held';
  }

  /** The agent goes on with it. False: a person has it. */
  drive(): boolean {
    if (this.#holders.size > 0) return false;
    if (!this.#driving) {
      this.#driving = true;
      this.#changed();
    }
    return true;
  }

  /** The agent needs a person. The same words again go on waiting, and are said only once. */
  async ask(words: string): Promise<Turnout> {
    const text = words.trim().slice(0, MAX_TEXT);
    if (this.#done === text) {
      this.#done = undefined;
      return 'free';
    }
    if (this.#asked?.text !== text) {
      this.#asked = { id: randomUUID(), text, at: new Date().toISOString() };
      this.#done = undefined;
      this.#driving = false;
      this.#changed();
    }
    await this.#until(() => this.#done === text);
    if (this.#done !== text) return 'held';
    this.#done = undefined;
    return 'free';
  }

  /** No command came for a while. What was asked stays. */
  rest(): void {
    if (!this.#driving) return;
    this.#driving = false;
    this.#changed();
  }

  /** The turn is over, so nobody waits for an answer, and the agent is done with the browser. */
  forget(): void {
    this.#done = undefined;
    if (this.#asked === null && !this.#driving) return;
    this.#asked = null;
    this.#driving = false;
    this.#changed();
  }

  #finish(): void {
    if (this.#holders.size > 0 || this.#asked === null) return;
    this.#done = this.#asked.text;
    this.#asked = null;
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  async #until(isTrue: () => boolean): Promise<void> {
    if (isTrue()) return;
    const limit = new AbortController();
    const look = () => {
      if (isTrue()) limit.abort();
    };
    this.#listeners.add(look);
    await sleep(this.#waitMs, undefined, { signal: limit.signal }).catch(() => undefined);
    this.#listeners.delete(look);
  }
}
