import { type ChildProcess, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { cleanEnv } from '../clean-env.ts';
import {
  type HarnessSignIn,
  type SignInAnswer,
  SignInError,
  type SignInOptions,
  type SignInStep,
} from '../sign-in.ts';
import { CLI_ENV, isRenewable, TOKEN_FILE } from './login-file.ts';

/** The program gives up after five minutes, which no flag changes. A little less, to be the first to say so. */
const WAITS_MS = 5 * 60_000 - 10_000;
const STEP_TIMEOUT_MS = 60_000;
const OUTPUT_CHARS = 64 * 1024;
const DETAIL_CHARS = 300;

const LINK = /https:\/\/\S+(?=\s)/;
const PLANS = /Select a plan for (\S+):\r?\n((?:\s*\d+\. .+\r?\n)+)\s*Enter plan number/;
const SIGNED_IN = /^Signed in as (\S+)/m;

/**
 * Signs in with `agy login --no-browser`. It prints an address of Google, asks for the code that
 * Google's page for Antigravity then shows, and for the plan if the person has any. It holds the
 * client's credentials and the PKCE verifier, and talks to Google; nothing here does.
 */
export async function startAntigravitySignIn(options: SignInOptions): Promise<HarnessSignIn> {
  const login = new CliLogin(options);
  try {
    return await login.begin();
  } catch (error) {
    await login.end();
    throw error;
  }
}

class CliLogin {
  readonly #child: ChildProcess;
  readonly #home: string;
  readonly #timeoutMs: number;
  /** Everything it wrote since the last answer. */
  #output = '';
  #exit: { code: number | null } | undefined;
  #startError: Error | undefined;
  #changed: () => void = () => undefined;
  #plans: { email: string; plans: string[] } | undefined;
  #answered = false;

  constructor({
    home,
    command = ['agy'],
    baseEnv = process.env,
    stepTimeoutMs = STEP_TIMEOUT_MS,
  }: SignInOptions) {
    this.#home = home;
    this.#timeoutMs = stepTimeoutMs;
    const [program = 'agy', ...leading] = command;
    // Its own process group, so that whatever it starts ends with it.
    const child = spawn(program, [...leading, 'login', '--no-browser'], {
      cwd: home,
      env: { ...cleanEnv(baseEnv, CLI_ENV), HOME: home },
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.#child = child;
    child.stdin.on('error', () => undefined);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (chunk: string) => {
        this.#output = (this.#output + chunk).slice(-OUTPUT_CHARS);
        this.#changed();
      });
    }
    child.once('error', (error) => {
      this.#startError = error;
      this.#changed();
    });
    // `close` comes after the last output, `exit` may not.
    child.once('close', (code) => {
      this.#exit = { code };
      this.#changed();
    });
  }

  async begin(): Promise<HarnessSignIn> {
    const link = await this.#until(() => LINK.exec(this.#output)?.[0]);
    if (link === undefined) throw this.#failure();
    const url = URL.parse(link);
    // The person is going to type their password there.
    if (url?.protocol !== 'https:' || url.host !== 'accounts.google.com') {
      throw new SignInError('failed', 'Antigravity gave an address that is not one of Google');
    }
    return {
      authorizationUrl: url.href,
      waitsMs: WAITS_MS,
      answer: (answer) => this.#answer(answer),
      end: () => this.end(),
    };
  }

  async #answer(answer: SignInAnswer): Promise<SignInStep> {
    if ('code' in answer) {
      if (this.#answered) throw new SignInError('failed', 'this sign-in already has a code');
      this.#answered = true;
      this.#say(answer.code);
      return this.#next();
    }
    const plans = this.#plans;
    if (plans?.plans[answer.plan] === undefined) {
      throw new SignInError('failed', 'there is no such plan to choose');
    }
    return this.#choose(answer.plan);
  }

  #choose(plan: number): Promise<SignInStep> {
    this.#plans = undefined;
    this.#say(String(plan + 1));
    return this.#next();
  }

  /** What it asks next, or the login. */
  async #next(): Promise<SignInStep> {
    const asked = await this.#until(() => PLANS.exec(this.#output) ?? undefined);
    if (asked) {
      const [, email = '', list = ''] = asked;
      const plans = Array.from(list.matchAll(/\d+\. (.+)/g), ([, name = '']) => name.trim());
      this.#plans = { email, plans };
      // Nothing to choose between.
      if (plans.length === 1) return this.#choose(0);
      return { step: 'choose_plan', email, plans };
    }
    if (this.#exit?.code !== 0) throw this.#failure();
    const credential = await readFile(join(this.#home, TOKEN_FILE), 'utf8').catch(() => '');
    if (!isRenewable(credential)) {
      throw new SignInError('failed', 'Antigravity said it is signed in, but left no login that can be used');
    }
    return { step: 'done', email: SIGNED_IN.exec(this.#output)?.[1] ?? null, credential };
  }

  #say(line: string): void {
    this.#output = '';
    if (this.#child.stdin?.writable) this.#child.stdin.write(`${line}\n`);
  }

  /** Waits until `find` finds something in the output. Undefined when the program ended first. */
  async #until<T>(find: () => T | undefined): Promise<T | undefined> {
    const deadline = performance.now() + this.#timeoutMs;
    for (;;) {
      const found = find();
      if (found !== undefined) return found;
      if (this.#exit || this.#startError) return undefined;
      const left = deadline - performance.now();
      if (left <= 0) throw new SignInError('unavailable', 'Antigravity did not answer in time');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.#changed = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }

  /** Says why it ended, by the words of its last `Error:` line. */
  #failure(): SignInError {
    if (this.#startError) return new SignInError('unavailable', 'the Antigravity CLI cannot be started here');
    const words = stripVTControlCharacters(this.#output)
      .split('\n')
      .findLast((line) => line.startsWith('Error: '))
      ?.slice('Error: '.length)
      .replace(/\b(?:ya29\.|1\/\/|GOCSPX-|4\/)\S+/g, '[redacted]')
      .trim()
      .slice(0, DETAIL_CHARS);
    if (!words) return new SignInError('failed', 'Antigravity ended without a reason');
    if (words.startsWith('login timed out')) return new SignInError('expired', 'the sign-in took too long');
    if (words.startsWith('login cancelled')) return new SignInError('expired', 'the sign-in was cancelled');
    if (words.startsWith('token exchange failed')) {
      return /oauth2: "|invalid_grant/.test(words)
        ? new SignInError('code_refused', 'Google did not accept the code')
        : new SignInError('unavailable', 'Google could not be reached');
    }
    if (/\b(?:dial tcp|i\/o timeout|tls:|no such host|connection refused)/.test(words)) {
      return new SignInError('unavailable', 'Google could not be reached');
    }
    // Mostly Google's own words, about the account: no plan, wrong country, not of age.
    return new SignInError('refused', words);
  }

  async end(): Promise<void> {
    const { pid } = this.#child;
    if (pid === undefined) return;
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
    if (!this.#exit)
      await new Promise<void>((resolve) =>
        this.#child.once('close', () => {
          resolve();
        }),
      );
  }
}
