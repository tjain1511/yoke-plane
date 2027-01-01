import type { HarnessKind, SignInServiceStarted, SignInServiceStep } from '@yoke/contracts';
import { getHarnessAdapter, type SignInAnswer, SignInError } from '@yoke/harness-adapters';
import { makeHome, wipe } from './home.ts';

/** Each is a program that waits. The api allows one for each person and harness, or server. */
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

/** A program that waits for a person. */
export interface Waiting<Answer, Step> {
  authorizationUrl: string;
  waitsMs: number;
  /** Not over: it asks again. Throws `SignInError`, after which it is over. */
  answer(answer: Answer): Promise<{ step: Step; isOver: boolean }>;
  /** Safe to repeat. */
  end(): Promise<void>;
}

interface Open<Answer, Step> {
  home: string;
  signIn: Waiting<Answer, Step>;
  waitsMs: number;
  timer: NodeJS.Timeout;
  busy: boolean;
}

/** Signs somebody in to the account of a harness. */
export async function beginHarnessSignIn(
  harness: HarnessKind,
  home: string,
  { commands, stepTimeoutMs }: SignInsOptions = {},
): Promise<Waiting<SignInAnswer, SignInServiceStep>> {
  const adapter = getHarnessAdapter(harness);
  if (!adapter.startSignIn) {
    throw new SignInError('unavailable', `there is no sign-in for the ${harness} harness`);
  }
  const signIn = await adapter.startSignIn({
    home,
    command: commands?.[harness],
    ...(stepTimeoutMs !== undefined && { stepTimeoutMs }),
  });
  return {
    authorizationUrl: signIn.authorizationUrl,
    waitsMs: signIn.waitsMs,
    answer: async (answer) => {
      const step = await signIn.answer(answer);
      return { step, isOver: step.step === 'done' };
    },
    end: () => signIn.end(),
  };
}

/**
 * The sign-ins that wait for a person. Each is a program of the vendor with a HOME of its own in memory,
 * which is deleted with everything in it when the sign-in ends, however it ends.
 */
export class SignIns<Answer, Step> {
  readonly #options: SignInsOptions;
  /** Null while its program starts. */
  readonly #open = new Map<string, Open<Answer, Step> | null>();

  constructor(options: SignInsOptions = {}) {
    this.#options = options;
  }

  get size(): number {
    return this.#open.size;
  }

  async start(
    id: string,
    begin: (home: string) => Promise<Waiting<Answer, Step>>,
  ): Promise<SignInServiceStarted> {
    if (this.#open.has(id)) throw new SignInError('failed', 'this sign-in has already started');
    if (this.#open.size >= MAX_OPEN) {
      throw new SignInError('unavailable', 'too many people are signing in at the moment; try again later');
    }
    this.#open.set(id, null);
    let home: string | undefined;
    try {
      home = await makeHome(this.#options.directory);
      const signIn = await begin(home);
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
  async answer(id: string, answer: Answer): Promise<Step> {
    const open = this.#open.get(id);
    if (!open) throw new SignInError('expired', 'the sign-in took too long, or has ended; start again');
    if (open.busy) throw new SignInError('failed', 'the sign-in is still working on the last answer');
    open.busy = true;
    // The time is for the person. The program has its own for each step.
    clearTimeout(open.timer);
    try {
      const { step, isOver } = await open.signIn.answer(answer);
      if (isOver) await this.end(id, 'done');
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
