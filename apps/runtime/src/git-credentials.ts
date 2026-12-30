import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GitCredentialsResult } from '@yoke/contracts';
import { z } from 'zod';
import { type LineServer, openLineServer, quoted } from './line-server.ts';

export type GitCredentialsAnswer = GitCredentialsResult['result'];
type Refusal = Extract<GitCredentialsAnswer, { ok: false }>;

export interface GitAsk {
  protocol: string;
  /** With the port, if it is not the usual one. */
  host: string;
  path: string;
  /** Git was refused with the last one. */
  fresh: boolean;
}

/** One line of JSON from the helper. */
const HelperRequest = z.object({
  action: z.enum(['get', 'erase']),
  protocol: z.string().max(20),
  host: z.string().max(300),
  path: z.string().max(1_000),
});
const MAX_REQUEST = 4_096;

/**
 * What git runs when it needs to sign in. It holds nothing: it asks the runtime, whose address is in
 * the file next to it because the address changes when the runtime starts again. `quit` keeps git from
 * asking anybody else.
 */
const HELPER = `import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
const action = process.argv[2];
if (action !== 'get' && action !== 'erase') process.exit(0);
const refuse = (why) => {
  if (action === 'get') {
    process.stderr.write('yoke: ' + why + '\\n');
    process.stdout.write('quit=1\\n');
  }
  process.exit(0);
};
const asked = Object.fromEntries(
  readFileSync(0, 'utf8').split('\\n').filter((line) => line.includes('=')).map((line) => {
    const at = line.indexOf('=');
    return [line.slice(0, at), line.slice(at + 1)];
  }),
);
const { protocol = '', host = '', path = '' } = asked;
let address = '';
try {
  address = readFileSync(new URL('./address', import.meta.url), 'utf8');
} catch {
  refuse('the runtime of this session is not running');
}
const socket = connect(address);
let answer = '';
socket.setEncoding('utf8');
socket.on('error', () => refuse('the runtime of this session cannot be reached'));
socket.on('connect', () => socket.write(JSON.stringify({ action, protocol, host, path }) + '\\n'));
socket.on('data', (text) => (answer += text));
socket.on('end', () => {
  if (action === 'erase') process.exit(0);
  let result;
  try {
    result = JSON.parse(answer);
  } catch {
    refuse('the runtime of this session did not answer');
  }
  if (!result.ok) refuse(result.error);
  process.stdout.write('username=' + result.username + '\\npassword=' + result.password + '\\n');
});
`;

/**
 * Lets git on this machine sign in with credentials that the control plane gives out for each use. They
 * pass through this process and the helper, and are written nowhere.
 */
export class GitCredentials {
  /** What goes into the configuration of a repository, and names no secret. */
  readonly helper: string;
  readonly #directory: string;
  readonly #ask: (ask: GitAsk) => Promise<GitCredentialsAnswer>;
  /** What git was refused with, by address, until the next request for it. */
  readonly #refused = new Set<string>();
  readonly #asking = new Map<string, Promise<GitCredentialsAnswer>>();
  #opening: Promise<LineServer> | undefined;
  #lastRefusal: Refusal | undefined;
  #erased = false;

  /** `directory` is for the helper. `ask` never rejects. */
  constructor(directory: string, ask: (ask: GitAsk) => Promise<GitCredentialsAnswer>) {
    this.#directory = directory;
    this.#ask = ask;
    this.helper = `!${quoted(process.execPath)} ${quoted(join(directory, 'helper.mjs'))}`;
  }

  /** Starts to answer. Safe to repeat. */
  async open(): Promise<void> {
    this.#opening ??= this.#open();
    this.#opening.catch(() => (this.#opening = undefined));
    await this.#opening;
  }

  async close(): Promise<void> {
    await (await this.#opening?.catch(() => undefined))?.close();
  }

  /** What happened since the last `forget`, to explain why git failed. */
  get refusal(): Refusal | undefined {
    return this.#lastRefusal;
  }
  /** Whether git was refused with a credential since then. */
  get wasRefused(): boolean {
    return this.#erased;
  }
  forget(): void {
    this.#lastRefusal = undefined;
    this.#erased = false;
  }

  async #open(): Promise<LineServer> {
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    const server = await openLineServer((line) => this.#answer(line), MAX_REQUEST);
    await writeFile(join(this.#directory, 'helper.mjs'), HELPER, { mode: 0o600 });
    await writeFile(join(this.#directory, 'address'), server.address, { mode: 0o600 });
    return server;
  }

  async #answer(line: string): Promise<GitCredentialsAnswer> {
    let request: z.infer<typeof HelperRequest>;
    try {
      request = HelperRequest.parse(JSON.parse(line));
    } catch {
      return { ok: false, problem: 'failed', error: 'the request for a credential is not valid' };
    }
    const { action, ...where } = request;
    const key = JSON.stringify(where);
    if (action === 'erase') {
      this.#refused.add(key);
      this.#erased = true;
      return { ok: false, problem: 'failed', error: 'forgotten' };
    }
    // Processes that ask at the same time share an answer.
    let asking = this.#asking.get(key);
    if (!asking) {
      asking = this.#ask({ ...where, fresh: this.#refused.delete(key) }).finally(() => {
        this.#asking.delete(key);
      });
      this.#asking.set(key, asking);
    }
    const answer = await asking;
    if (!answer.ok) this.#lastRefusal = answer;
    return answer;
  }
}
