import type { HarnessSignInProblem } from '@yoke/contracts';

/** What the person gave: the code from the vendor's page, or the position of the plan they chose. */
export type SignInAnswer = { code: string } | { plan: number };

export type SignInStep =
  | { step: 'choose_plan'; email: string | null; plans: string[] }
  /** `credential` is the login in the form that `secretEnvFor` takes. */
  | { step: 'done'; email: string | null; credential: string };

export interface SignInOptions {
  /** An empty directory that only this sign-in uses. The caller deletes it afterwards. */
  home: string;
  /** The program and leading arguments to run instead of the vendor's binary. For tests. */
  command?: readonly string[] | undefined;
  /** Where PATH is taken from. Nothing else is read from it. */
  baseEnv?: Readonly<Record<string, string | undefined>>;
  /** How long the vendor's program may take for each step. */
  stepTimeoutMs?: number;
}

/** One sign-in at a vendor, which the vendor's own program carries out (ADR 0032). */
export interface HarnessSignIn {
  /** Where the person signs in, in their own browser. */
  readonly authorizationUrl: string;
  /** How long the vendor's program waits for an answer, from now. */
  readonly waitsMs: number;
  /** One answer at a time. Throws `SignInError`, after which the sign-in is over. */
  answer(answer: SignInAnswer): Promise<SignInStep>;
  /** Ends the vendor's program, whatever it does. Safe to repeat. */
  end(): Promise<void>;
}

export class SignInError extends Error {
  override readonly name = 'SignInError';
  readonly problem: HarnessSignInProblem;
  /** The message is for the person, and never has a part of a login in it. */
  constructor(problem: HarnessSignInProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}
