import type { HarnessKind, SignInServiceStarted, SignInServiceStep } from '@yoke/contracts';
import {
  getHarnessAdapter,
  type HarnessSignIn,
  type SignInAnswer,
  SignInError,
} from '@yoke/harness-adapters';
import { makeHome, wipe } from './home.ts';

/** Each is a program that waits. The api allows one for each person and harness. */
const MAX_OPEN = 20;

export interface SignInsOptions {
  /** Programs to run instead of the vendors'. For tests. */
  commands?: Partial<Record<HarnessKind, readonly string[]>>;
  /** Where the programs get their HOME. In the container /tmp, which is memory. */
  directory?: string;
  /** How long to wait for an answer, instead of as long as the vendor's program does. */
  waitsMs?: number;
  stepTimeoutMs?: number;
  onEnd?: (id: string, how: string) => void;
}

interface Open {
  home: string;
  signIn: HarnessSignIn;
  waitsMs: number;
  timer: NodeJS.Timeout;
  busy: boolean;
}

/**
 * The sign-ins that wait for a person. Each is a program of the vendor with a HOME of its own in memory,
 * which is deleted with everything in it when the sign-in ends, however it ends.
 */
export class SignIns {
  readonly #options: SignInsOptions;
  /** Null while its program starts. */
  readonly #open = new Map<string, Open | null>();

  constructor(options: SignInsOptions = {}) {
    this.#options = options;
  }

  get size(): number {
    return this.#open.size;
  }

  async start(id: string, harness: HarnessKind): Promise<SignInServiceStarted> {
    const adapter = getHarnessAdapter(harness);
    if (!adapter.startSignIn) {
      throw new SignInError('unavailable', `there is no sign-in for the ${harness} harness`);
    }
    if (this.#open.has(id)) throw new SignInError('failed', 'this sign-in has already started');
    if (this.#open.size >= MAX_OPEN) {
      throw new SignInError('unavailable', 'too many people are signing in at the moment; try again later');
    }
    this.#open.set(id, null);
    const { commands, directory, stepTimeoutMs } = this.#options;
    let home: string | undefined;
    try {
      home = await makeHome(directory);
      const signIn = await adapter.startSignIn({
        home,
        command: commands?.[harness],
        ...(stepTimeoutMs !== undefined && { stepTimeoutMs }),
      });
      // Cancelled while it started.
      if (!this.#open.has(id)) {
        await signIn.end();
        throw new SignInError('expired', 'the sign-in was cancelled');
      }
      const { waitsMs = signIn.waitsMs } = this.#options;
      const expiresAt = new Date(Date.now() + waitsMs);
      this.#open.set(id, { home, signIn, waitsMs, timer: this.#expireIn(id, waitsMs), busy: false });
      return { authorizationUrl: signIn.authorizationUrl, expiresAt: expiresAt.toISOString() };
    } catch (error) {
      this.#open.delete(id);
      if (home !== undefined) await wipe(home);
      throw error;
    }
  }

  /** Gives the person's answer to the program. Afterwards the sign-in is over, unless it asks again. */
  async answer(id: string, answer: SignInAnswer): Promise<SignInServiceStep> {
    const open = this.#open.get(id);
    if (!open) throw new SignInError('expired', 'the sign-in took too long, or has ended; start again');
    if (open.busy) throw new SignInError('failed', 'the sign-in is still working on the last answer');
    open.busy = true;
    // The time is for the person. The program has its own for each step.
    clearTimeout(open.timer);
    try {
      const step = await open.signIn.answer(answer);
      if (step.step === 'done') await this.end(id, 'done');
      else if (this.#open.has(id)) open.timer = this.#expireIn(id, open.waitsMs);
      return step;
    } catch (error) {
      // Ended by `end` while it worked.
      const ended = !this.#open.has(id);
      await this.end(id, error instanceof SignInError ? error.problem : 'failed');
      throw ended ? new SignInError('expired', 'the sign-in was cancelled') : error;
    } finally {
      open.busy = false;
    }
  }

  #expireIn(id: string, ms: number): NodeJS.Timeout {
    return setTimeout(() => void this.end(id, 'expired'), ms);
  }

  /** Safe to repeat, also for one that never was. */
  async end(id: string, how: string): Promise<void> {
    const open = this.#open.get(id);
    this.#open.delete(id);
    if (!open) return;
    clearTimeout(open.timer);
    await open.signIn.end();
    await wipe(open.home);
    this.#options.onEnd?.(id, how);
  }

  async close(): Promise<void> {
    await Promise.all([...this.#open.keys()].map((id) => this.end(id, 'shutdown')));
  }
}
