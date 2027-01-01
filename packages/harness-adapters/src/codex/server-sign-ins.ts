import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type RemoteServer, type ServerOAuth, ServerTool, harnessRedirectAddress } from '@yoke/contracts';
import { stringify } from 'smol-toml';
import { z } from 'zod';
import { finishFailure } from '../claude-code/sign-in-failure.ts';
import { cleanEnv } from '../clean-env.ts';
import { writeHomeFiles } from '../cli/home.ts';
import { type JsonObject, readJsonLines } from '../cli/json-lines.ts';
import { readObject } from '../cli/machine-servers.ts';
import {
  checkAuthorizationUrl,
  type ServerSignIn,
  type ServerSignInOptions,
  type ServerSignIns,
} from '../server-sign-ins.ts';
import { SignInError } from '../sign-in.ts';
import { machineSignIns } from './machine-sign-ins.ts';
import {
  accessOnly,
  asCredentials,
  callbackPathOf,
  clientOf,
  CREDENTIALS_FILE,
  entryOf,
  expiryOf,
  keyOf,
  type KeptEntry,
  parseEntry,
  parseKept,
  secretsOf,
} from './server-entry.ts';
import { isClientRefused, startFailure } from './sign-in-failure.ts';

const PROGRAM = ['codex'];
/** The program gives up after five minutes. A little less, to be the first to say so. */
const WAITS_MS = 5 * 60_000 - 10_000;
const STEP_TIMEOUT_MS = 45_000;
const EXIT_WITHIN_MS = 3_000;
const OUTPUT_CHARS = 64 * 1024;
const MAX_FILE = 1024 * 1024;

const unavailable = (message: string) => new SignInError('unavailable', message);

/** A home with this server, maybe with its sign-in or a client, and nothing else. */
async function furnish(
  home: string,
  { name, url }: RemoteServer,
  { kept, oauth }: { kept?: KeptEntry; oauth?: ServerOAuth | undefined } = {},
): Promise<void> {
  const { client = null, scopes = [] } = oauth ?? { client: kept && clientOf(kept) };
  const port = client?.callbackPort;
  const introduction = client && {
    client_id: client.clientId,
    ...(client.clientSecret !== null && { client_secret: client.clientSecret }),
  };
  const config = {
    ...{ mcp_oauth_credentials_store: 'file', check_for_update_on_startup: false },
    // Of a server itself, Codex takes the port but not always the address. Its own would be 127.0.0.1.
    ...(port && { mcp_oauth_callback_port: port, mcp_oauth_callback_url: harnessRedirectAddress(port) }),
    features: { apps: false, plugins: false, remote_plugin: false },
    mcp_servers: {
      [name]: { url, ...(scopes.length > 0 && { scopes }), ...(introduction && { oauth: introduction }) },
    },
  };
  await writeHomeFiles(join(home, '.codex'), [
    { path: 'config.toml', content: stringify(config) },
    ...(kept ? [{ path: CREDENTIALS_FILE, content: JSON.stringify({ [kept.key]: kept.entry }) }] : []),
  ]);
}
const readFurnished = (home: string) => readObject(join(home, '.codex', CREDENTIALS_FILE), MAX_FILE);

const environment = ({ home, baseEnv = process.env, proxy }: ServerSignInOptions): Record<string, string> =>
  cleanEnv(baseEnv, {
    HOME: home,
    CODEX_HOME: join(home, '.codex'),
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

export const codexServerSignIns: ServerSignIns = {
  start: async (server, options, oauth) => {
    await furnish(options.home, server, { oauth });
    const login = new ServerLogin(server, options, oauth?.client ?? null);
    try {
      return await login.begin();
    } catch (error) {
      await login.end();
      throw error;
    }
  },

  renew: async (server, credential, options) => {
    const { home } = options;
    const before = { ...parseKept(credential), key: keyOf(server) };
    if (!before.entry.refresh_token) throw new SignInError('refused', 'the sign-in cannot be renewed');
    // The program renews what is over before it connects, and needs no login of its own for that.
    await furnish(home, server, { kept: { ...before, entry: { ...before.entry, expires_at: 1 } } });
    // What it says is for people. What counts is what it keeps.
    const status = await statusOf(server, options).catch((error: unknown) => {
      if (!(error instanceof SignInError)) throw error;
      return undefined;
    });
    const file = await readFurnished(home);
    const after = entryOf(file, server);
    if (!after || after.entry.access_token === before.entry.access_token) {
      if (file === undefined) throw unavailable('Codex did not renew the sign-in');
      // It forgets what the server did not take, and keeps it when the server could not be asked.
      const isKept = Boolean(parseEntry(asCredentials(file)[before.key])?.refresh_token);
      if (isKept && !isClientRefused(status?.toolsError ?? ''))
        throw unavailable('the server could not be reached to renew the sign-in');
      throw new SignInError('refused', 'the server did not renew the sign-in');
    }
    const { client_id: clientId, issuer } = before.entry;
    if (after.entry.client_id !== clientId || after.entry.issuer !== issuer) {
      throw new SignInError('refused', 'the renewed sign-in is not the one that was there before');
    }
    // A server that gives no new one goes on with the old one.
    const refreshToken = after.entry.refresh_token ?? before.entry.refresh_token;
    const { client } = before;
    const entry = { ...after.entry, refresh_token: refreshToken };
    return JSON.stringify({ ...after, entry, ...(client && { client }) });
  },

  tools: async (server, credential, options) => {
    await furnish(
      options.home,
      server,
      credential === null ? {} : { kept: { ...accessOnly(parseKept(credential)), key: keyOf(server) } },
    );
    const { tools, toolsError, authStatus } = await statusOf(server, options);
    if (toolsError) {
      throw authStatus === 'notLoggedIn'
        ? new SignInError('refused', 'the server wants a sign-in')
        : unavailable('Codex could not connect to the server');
    }
    return Object.values(tools).flatMap((tool) => ServerTool.safeParse(tool).data ?? []);
  },

  expiresAt: (credential) => expiryOf(parseKept(credential).entry),
  forMachine: (credential) => JSON.stringify(accessOnly(parseKept(credential))),
  secrets: secretsOf,
  clientOf: (credential) => clientOf(parseKept(credential)),
  callbackPath: callbackPathOf,
  onMachine: machineSignIns,
};

/**
 * Signs in with `codex mcp login --no-browser`. It finds out how, registers with the server, prints the address
 * to sign in at, and takes the address at which the browser ended.
 */
class ServerLogin implements ServerSignIn {
  authorizationUrl = '';
  readonly waitsMs = WAITS_MS;
  readonly #child: ChildProcess;
  readonly #server: RemoteServer;
  readonly #home: string;
  readonly #timeoutMs: number;
  readonly #isBlocked: () => boolean;
  readonly #client: ServerOAuth['client'];
  #output = '';
  #isOver = false;
  #startError = false;
  #changed: () => void = () => undefined;

  constructor(server: RemoteServer, options: ServerSignInOptions, client: ServerOAuth['client']) {
    const { home, command = PROGRAM, stepTimeoutMs = STEP_TIMEOUT_MS } = options;
    this.#server = server;
    this.#home = home;
    this.#timeoutMs = stepTimeoutMs;
    this.#isBlocked = options.isBlocked ?? (() => false);
    this.#client = client;
    const [program = 'codex', ...leading] = command;
    const child = spawn(program, [...leading, 'mcp', 'login', server.name, '--no-browser'], {
      cwd: home,
      env: environment(options),
      detached: true,
      stdio: 'pipe',
    });
    this.#child = child;
    child.stdin.on('error', () => undefined);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (chunk: string) => {
        this.#output = (this.#output + chunk).slice(-OUTPUT_CHARS);
        this.#changed();
      });
    }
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
      const [, address, rest = ''] = /(https?:\/\/\S+)\s([\s\S]*)/.exec(this.#output) ?? [];
      return /callback url/i.test(rest) ? address : undefined;
    });
    if (found === undefined) throw this.#failure();
    this.authorizationUrl = checkAuthorizationUrl(this.#server, found);
    return this;
  }

  async finish(returnAddress: string): Promise<string> {
    if (this.#child.stdin?.writable) this.#child.stdin.write(`${returnAddress}\n`);
    await this.#until(() => undefined);
    const kept = entryOf(await readFurnished(this.#home), this.#server);
    if (kept) {
      const { clientSecret = null, callbackPort = null } = this.#client ?? {};
      return JSON.stringify({ ...kept, ...(this.#client && { client: { clientSecret, callbackPort } }) });
    }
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
      if (left <= 0) throw unavailable('Codex did not answer in time');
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
      ? unavailable('Codex cannot be started here')
      : startFailure(this.#output, { isBlocked: this.#isBlocked() });
  }

  end(): Promise<void> {
    return kill(this.#child);
  }
}

const Status = z.object({
  name: z.string(),
  authStatus: z.string().nullish(),
  tools: z.record(z.string(), z.unknown()).default({}),
  toolsError: z.string().nullish(),
});
const Answer = z.object({
  id: z.literal(2),
  result: z.object({ data: z.array(Status) }),
});

/** Connects to the server, without a conversation: no model is asked, and no login is needed. */
async function statusOf(server: RemoteServer, options: ServerSignInOptions): Promise<z.infer<typeof Status>> {
  const { home, command = PROGRAM, stepTimeoutMs = STEP_TIMEOUT_MS } = options;
  const [program = 'codex', ...leading] = command;
  const child = spawn(program, [...leading, 'app-server'], {
    cwd: home,
    env: environment(options),
    detached: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => undefined);
  child.on('error', () => undefined);
  const send = (message: JsonObject) => {
    if (child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => {
      resolve();
    });
  });
  const timer = setTimeout(() => void kill(child), stepTimeoutMs);
  try {
    const clientInfo = { name: 'yoke-plane', title: 'Yoke Plane', version: '0.0.0' };
    send({ id: 1, method: 'initialize', params: { clientInfo, capabilities: { experimentalApi: true } } });
    send({ method: 'initialized' });
    const params = { serverName: server.name, detail: 'toolsAndAuthOnly' };
    send({ id: 2, method: 'mcpServerStatus/list', params });
    for await (const message of readJsonLines(child.stdout)) {
      const found = Answer.safeParse(message).data?.result.data.find(({ name }) => name === server.name);
      if (found) return found;
      if (message['id'] === 2) break;
    }
    throw unavailable('Codex did not say how the server is');
  } finally {
    // It may still be writing down what it has renewed.
    child.stdin.end();
    await Promise.race([closed, sleep(EXIT_WITHIN_MS, undefined, { ref: false })]);
    clearTimeout(timer);
    await kill(child);
  }
}
