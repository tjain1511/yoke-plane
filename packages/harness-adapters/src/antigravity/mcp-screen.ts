import { type ChildProcess, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import type { RemoteServer } from '@yoke/contracts';
import { killGroup } from '../cli/kill-group.ts';
import { SignInError } from '../sign-in.ts';

const OUTPUT_CHARS = 256 * 1024;
/** How long a screen stays as it is before the next key. A key that comes while it is drawn can be lost. */
const STILL_MS = 400;
const MOST_DRAWING_MS = 3_000;
const KEYS = { enter: '\r', down: '\u001b[B', right: '\u001b[C' } as const;

/** What the program shows before one can type. Each has the keys that leave it as it is. */
const FIRST_SCREENS: readonly { shows: RegExp; keys: readonly (keyof typeof KEYS)[] }[] = [
  { shows: /Choose your color scheme/, keys: ['enter'] },
  // Its box, which lets Google use what is typed, stays empty. Then `Done`.
  {
    shows: /Terms of Service & Data Use[\s\S]*\[ \] Yes[\s\S]*\[Done\]/,
    keys: ['down', 'down', 'right', 'enter'],
  },
];
/** An address as a link of the terminal, which no screen is too narrow for. */
// eslint-disable-next-line no-control-regex
const LINK = /\u001b\]8;[^;]*;(https?:\/\/[^\u0007\u001b\s]+)(?:\u0007|\u001b\\)/;

/** The CLI then says only that it is not let in, and offers nothing to do about it. */
const NO_WAY_IN =
  'Antigravity found no way to sign in: the server lets no program register itself, and then needs the client ID of an OAuth application of your own, or it has no sign-in with OAuth';

const unavailable = (message: string) => new SignInError('unavailable', message);
const blocked = () =>
  new SignInError('refused', 'this installation does not allow connections to the address');
const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

export interface ScreenOptions {
  home: string;
  env: Record<string, string>;
  timeoutMs: number;
  /** Whether this installation refused a connection, which looks to the program like the server's doing. */
  isBlocked?: (() => boolean) | undefined;
}

/**
 * The `/mcp` screen of `agy` on a pseudo-terminal, in which its vendor documents the sign-in to a server:
 * choose the server, then `Authenticate`, open the address elsewhere, and paste the code. There is no command
 * for it. What it shows is never logged or told, because it repeats what is typed.
 */
export class McpScreen {
  readonly #child: ChildProcess;
  readonly #timeoutMs: number;
  readonly #isBlocked: () => boolean;
  /** Everything it wrote since the last key. */
  #output = '';
  #wroteAt = 0;
  #isOver = false;
  #startError = false;

  constructor(command: readonly string[], { home, env, timeoutMs, isBlocked = () => false }: ScreenOptions) {
    this.#timeoutMs = timeoutMs;
    this.#isBlocked = isBlocked;
    // So wide that the line of a server is not broken.
    const line = `stty cols 400 rows 60 2>/dev/null; exec ${command.map(quoted).join(' ')}`;
    const child = spawn('script', ['-qefc', line, '/dev/null'], {
      cwd: home,
      env: { ...env, TERM: 'xterm', SHELL: '/bin/sh' },
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.#child = child;
    child.stdin.on('error', () => undefined);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      this.#output = (this.#output + chunk).slice(-OUTPUT_CHARS);
      this.#wroteAt = performance.now();
    });
    child.once('error', () => {
      this.#startError = true;
    });
    child.once('close', () => {
      this.#isOver = true;
    });
  }

  /** Gives the address to sign in at. */
  async open({ name }: RemoteServer): Promise<string> {
    for (let screens = 0; ; screens++) {
      const first = await this.#until((text) =>
        text.includes('? for shortcuts') ? 'prompt' : FIRST_SCREENS.find(({ shows }) => shows.test(text)),
      );
      if (first === 'prompt') break;
      if (screens === FIRST_SCREENS.length) throw unavailable('Antigravity shows a screen that is not known');
      for (const key of first.keys) await this.#press(KEYS[key]);
    }
    await this.#press('/mcp');
    await this.#until((text) => text.includes('Manage MCP servers') || undefined);
    await this.#press(KEYS.enter);
    const state = await this.#until((text) => {
      const [, shown = ''] = /MCP Servers([\s\S]*)/.exec(text) ?? [];
      const line = shown.split('\n').findLast((one) => one.includes(name) && !one.includes('initializing'));
      return line === undefined ? undefined : line.includes('[Auth Needed]') ? 'sign-in' : line;
    });
    if (state !== 'sign-in') {
      if (this.#isBlocked()) throw blocked();
      if (/error:.*Unauthorized/i.test(state)) throw new SignInError('client_required', NO_WAY_IN);
      throw /error/i.test(state)
        ? unavailable('Antigravity cannot connect to the server')
        : new SignInError('refused', 'the server wants no sign-in');
    }
    await this.#press(KEYS.enter);
    await this.#until((text) => text.includes('Authenticate') || undefined);
    await this.#press(KEYS.right);
    await this.#press(KEYS.right);
    await this.#until((text) => text.includes('[Authenticate]') || undefined);
    await this.#press(KEYS.enter);
    return this.#until((text, raw) => {
      if (/Authentication failed|does not support|registration/i.test(text)) {
        if (this.#isBlocked()) throw blocked();
        const why =
          'the server refused to register Antigravity; it may take an OAuth application of your own';
        throw new SignInError('refused', why);
      }
      return text.includes('Paste the authorization code') ? LINK.exec(raw)?.[1] : undefined;
    });
  }

  /** Whether the program could sign in with it. */
  async answer(code: string): Promise<boolean> {
    this.#output = '';
    this.#write(`${code}${KEYS.enter}`);
    return this.#until((text) =>
      text.includes('Authentication successful')
        ? true
        : text.includes('Authentication failed')
          ? false
          : undefined,
    );
  }

  async #press(key: string): Promise<void> {
    const until = performance.now() + MOST_DRAWING_MS;
    while (performance.now() - this.#wroteAt < STILL_MS && performance.now() < until) await sleep(20);
    this.#output = '';
    this.#wroteAt = performance.now();
    this.#write(key);
  }

  #write(text: string): void {
    if (this.#child.stdin?.writable) this.#child.stdin.write(text);
  }

  async #until<T>(find: (text: string, raw: string) => T | undefined): Promise<T> {
    const deadline = performance.now() + this.#timeoutMs;
    for (;;) {
      const found = find(stripVTControlCharacters(this.#output), this.#output);
      if (found !== undefined) return found;
      if (this.#startError) throw unavailable('Antigravity cannot be started here');
      if (this.#isOver) throw unavailable('Antigravity ended before the sign-in was done');
      if (performance.now() > deadline) throw unavailable('Antigravity did not get to the sign-in in time');
      await sleep(20);
    }
  }

  end(): Promise<void> {
    return killGroup(this.#child);
  }
}
