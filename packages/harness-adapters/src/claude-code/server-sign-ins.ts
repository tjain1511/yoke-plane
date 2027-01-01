import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { type RemoteServer, type ServerOAuth, ServerTool } from '@yoke/contracts';
import { z } from 'zod';
import { cleanEnv } from '../clean-env.ts';
import { writeHomeFiles } from '../cli/home.ts';
import { readJsonLines } from '../cli/json-lines.ts';
import { readObject } from '../cli/machine-servers.ts';
import {
  checkAuthorizationUrl,
  type ServerSignIn,
  type ServerSignInOptions,
  type ServerSignIns,
} from '../server-sign-ins.ts';
import { SignInError } from '../sign-in.ts';
import { machineSignIns } from './machine-sign-ins.ts';
import { finishFailure, startFailure } from './sign-in-failure.ts';
import {
  accessOnly,
  clientOf,
  CREDENTIALS_FILE,
  entryOf,
  expiryOf,
  keyOf,
  type KeptEntry,
  parseKept,
  secretsOf,
} from './server-entry.ts';

const PROGRAM = ['claude'];
/** The program gives up after five minutes. A little less, to be the first to say so. */
const WAITS_MS = 5 * 60_000 - 10_000;
const STEP_TIMEOUT_MS = 45_000;
const OUTPUT_CHARS = 64 * 1024;
const MAX_FILE = 1024 * 1024;
/** Between two looks at a server that the program still connects to. */
const LOOK_AGAIN_MS = 250;

const unavailable = (message: string) => new SignInError('unavailable', message);
const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/** What the CLI calls `oauth` of a server. It is not part of the key of a sign-in. */
function oauthOf({ client, scopes }: ServerOAuth): object {
  return {
    ...(client && { clientId: client.clientId }),
    ...(client?.callbackPort && { callbackPort: client.callbackPort }),
    ...(scopes.length > 0 && { scopes: scopes.join(' ') }),
  };
}

const configOf = ({ name, url }: RemoteServer, oauth?: ServerOAuth) => ({
  mcpServers: { [name]: { type: 'http', url, ...(oauth && { oauth: oauthOf(oauth) }) } },
});

/** A home with this server, maybe with its sign-in or a client, and nothing else. */
async function furnish(
  home: string,
  server: RemoteServer,
  { kept, oauth }: { kept?: KeptEntry; oauth?: ServerOAuth | undefined } = {},
): Promise<void> {
  const clientSecret = oauth?.client?.clientSecret ?? kept?.entry.clientSecret;
  const credentials = {
    ...(kept && { mcpOAuth: { [kept.key]: kept.entry } }),
    // The CLI looks for a client secret here, and not in the sign-in that has it too.
    ...(clientSecret && { mcpOAuthClientConfig: { [keyOf(server)]: { clientSecret } } }),
  };
  await writeHomeFiles(join(home, '.claude'), [
    { path: '.claude.json', content: JSON.stringify(configOf(server, oauth)) },
    ...(Object.keys(credentials).length > 0
      ? [{ path: CREDENTIALS_FILE, content: JSON.stringify(credentials) }]
      : []),
  ]);
}
const readFurnished = (home: string) => readObject(join(home, '.claude', CREDENTIALS_FILE), MAX_FILE);

const environment = ({ home, baseEnv = process.env, proxy }: ServerSignInOptions): Record<string, string> =>
  cleanEnv(baseEnv, {
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ...(proxy !== undefined && { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: '' }),
  });

/** Its process group, so that whatever it started ends with it. */
async function kill(child: ChildProcess): Promise<void> {
  const { pid } = child;
  if (pid === undefined) return;
  const over = child.exitCode !== null || child.signalCode !== null;
  const closed = over ? undefined : new Promise((resolve) => child.once('close', resolve));
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
  await closed;
}

export const claudeCodeServerSignIns: ServerSignIns = {
  start: async (server, options, oauth) => {
    await furnish(options.home, server, { oauth });
    const login = new ServerLogin(server, options);
    try {
      return await login.begin();
    } catch (error) {
      await login.end();
      throw error;
    }
  },

  renew: async (server, credential, options) => {
    const { home, command = PROGRAM, stepTimeoutMs = STEP_TIMEOUT_MS } = options;
    const before = { ...parseKept(credential), key: keyOf(server) };
    if (!before.entry.refreshToken) throw new SignInError('refused', 'the sign-in cannot be renewed');
    // The program renews what is over before it connects, and needs no login of its own for that.
    await furnish(home, server, { kept: { ...before, entry: { ...before.entry, expiresAt: 1 } } });
    const [program = 'claude', ...leading] = command;
    await new Promise<void>((resolve) => {
      const limits = { timeout: stepTimeoutMs, killSignal: 'SIGKILL' } as const;
      const where = { cwd: home, env: environment(options) };
      execFile(program, [...leading, 'mcp', 'list'], { ...where, ...limits }, () => {
        // What it says is for people. What counts is what it keeps.
        resolve();
      });
    });
    const file = await readFurnished(home);
    const after = entryOf(file, server);
    if (!after) {
      if (file === undefined) throw unavailable('Claude Code did not renew the sign-in');
      throw new SignInError('refused', 'the server did not renew the sign-in');
    }
    if (after.entry.accessToken === before.entry.accessToken) {
      throw unavailable('the server could not be reached to renew the sign-in');
    }
    const { clientId, clientSecret, issuer } = before.entry;
    if (after.entry.clientId !== clientId || after.entry.issuer !== issuer) {
      throw new SignInError('refused', 'the renewed sign-in is not the one that was there before');
    }
    // A server that gives no new one goes on with the old one.
    const refreshToken = after.entry.refreshToken ?? before.entry.refreshToken;
    return JSON.stringify({
      ...after,
      entry: { ...(clientSecret && { clientSecret }), ...after.entry, refreshToken },
    });
  },

  tools: async (server, credential, options) => {
    await furnish(
      options.home,
      server,
      credential === null ? {} : { kept: { ...accessOnly(parseKept(credential)), key: keyOf(server) } },
    );
    return listTools(server, options);
  },

  expiresAt: (credential) => expiryOf(parseKept(credential).entry),
  forMachine: (credential) => JSON.stringify(accessOnly(parseKept(credential))),
  secrets: secretsOf,
  clientOf: (credential) => clientOf(parseKept(credential).entry),
  onMachine: machineSignIns({ harness: '.yoke/harness/claude-code/.claude', terminal: '.claude' }),
};

/**
 * Signs in with `claude mcp login --no-browser`. It finds out how, registers with the server, prints the
 * address to sign in at, and takes the address at which the browser ended. It asks only on a terminal.
 */
class ServerLogin implements ServerSignIn {
  authorizationUrl = '';
  readonly waitsMs = WAITS_MS;
  readonly #child: ChildProcess;
  readonly #server: RemoteServer;
  readonly #home: string;
  readonly #timeoutMs: number;
  readonly #isBlocked: () => boolean;
  /** Everything it wrote since the last answer. The terminal repeats the answer, which has a code in it. */
  #output = '';
  #isOver = false;
  #startError = false;
  #changed: () => void = () => undefined;

  constructor(server: RemoteServer, options: ServerSignInOptions) {
    const { home, command = PROGRAM, stepTimeoutMs = STEP_TIMEOUT_MS } = options;
    this.#server = server;
    this.#home = home;
    this.#timeoutMs = stepTimeoutMs;
    this.#isBlocked = options.isBlocked ?? (() => false);
    const words = [...command, 'mcp', 'login', server.name, '--no-browser'].map(quoted).join(' ');
    // So wide that no address is broken into lines.
    const line = `stty cols 9000 2>/dev/null; exec ${words}`;
    const child = spawn('script', ['-qefc', line, '/dev/null'], {
      cwd: home,
      env: { ...environment(options), TERM: 'xterm', SHELL: '/bin/sh' },
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.#child = child;
    child.stdin.on('error', () => undefined);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      this.#output = (this.#output + chunk).slice(-OUTPUT_CHARS);
      this.#changed();
    });
    child.once('error', () => {
      this.#startError = true;
      this.#changed();
    });
    child.once('close', () => {
      this.#isOver = true;
      this.#changed();
    });
  }

  async begin(): Promise<this> {
    const found = await this.#until(() => {
      const text = stripVTControlCharacters(this.#output);
      const [, rest = ''] = /authorize:([\s\S]*)/i.exec(text) ?? [];
      return /paste/i.test(rest) ? /https?:\/\/\S+(?=\s)/.exec(rest)?.[0] : undefined;
    });
    if (found === undefined) throw this.#failure();
    this.authorizationUrl = checkAuthorizationUrl(this.#server, found);
    return this;
  }

  async finish(returnAddress: string): Promise<string> {
    this.#output = '';
    if (this.#child.stdin?.writable) this.#child.stdin.write(`${returnAddress}\r`);
    // It ends by itself, or asks again when it cannot use the answer.
    const asksAgain = () => /paste/i.test(stripVTControlCharacters(this.#output)) || undefined;
    await this.#until(asksAgain);
    const kept = entryOf(await readFurnished(this.#home), this.#server);
    if (kept) return JSON.stringify(kept);
    if (this.#startError) throw this.#failure();
    throw finishFailure(this.#output, returnAddress);
  }

  /** Waits until `find` finds something. Undefined when the program ended first. */
  async #until<T>(find: () => T | undefined): Promise<T | undefined> {
    const deadline = performance.now() + this.#timeoutMs;
    for (;;) {
      const found = find();
      if (found !== undefined) return found;
      if (this.#isOver || this.#startError) return undefined;
      const left = deadline - performance.now();
      if (left <= 0) throw unavailable('Claude Code did not answer in time');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.#changed = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }

  #failure(): SignInError {
    return this.#startError
      ? unavailable('Claude Code cannot be started here')
      : startFailure(this.#output, { isBlocked: this.#isBlocked() });
  }

  end(): Promise<void> {
    return kill(this.#child);
  }
}

const Status = z.object({
  type: z.literal('control_response'),
  response: z.object({
    response: z.object({
      mcpServers: z.array(
        z.object({ name: z.string(), status: z.string(), tools: z.array(z.unknown()).default([]) }),
      ),
    }),
  }),
});

/** Starts a conversation without a message: no model is asked, and no login is needed. */
async function listTools(server: RemoteServer, options: ServerSignInOptions): Promise<ServerTool[]> {
  const { home, command = PROGRAM, stepTimeoutMs = STEP_TIMEOUT_MS } = options;
  const config = join(home, 'servers.json');
  await writeHomeFiles(home, [{ path: 'servers.json', content: JSON.stringify(configOf(server)) }]);
  const [program = 'claude', ...leading] = command;
  const child = spawn(
    program,
    [
      ...[...leading, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
      ...['--mcp-config', config, '--strict-mcp-config'],
    ],
    { cwd: home, env: environment(options), detached: true, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  child.stdin.on('error', () => undefined);
  child.on('error', () => undefined);
  const send = (id: string, subtype: string) => {
    const request = { type: 'control_request', request_id: id, request: { subtype } };
    if (child.stdin.writable) child.stdin.write(`${JSON.stringify(request)}\n`);
  };
  const timer = setTimeout(() => void kill(child), stepTimeoutMs);
  try {
    send('start', 'initialize');
    send('look', 'mcp_status');
    for await (const message of readJsonLines(child.stdout)) {
      const answer = Status.safeParse(message).data?.response.response.mcpServers;
      const now = answer?.find(({ name }) => name === server.name);
      if (!now) continue;
      if (now.status === 'connected')
        return now.tools.flatMap((tool) => ServerTool.safeParse(tool).data ?? []);
      if (now.status === 'needs-auth') {
        throw new SignInError('refused', 'the server wants a sign-in');
      }
      if (now.status !== 'pending') throw unavailable('Claude Code could not connect to the server');
      setTimeout(send, LOOK_AGAIN_MS, 'look', 'mcp_status');
    }
    throw unavailable('Claude Code did not list the tools of the server');
  } finally {
    clearTimeout(timer);
    await kill(child);
  }
}
