import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type RemoteServer, type ServerOAuth, ServerTool } from '@yoke/contracts';
import { cleanEnv } from '../clean-env.ts';
import { writeHomeFiles } from '../cli/home.ts';
import { readJsonLines } from '../cli/json-lines.ts';
import { killGroup } from '../cli/kill-group.ts';
import { readObject } from '../cli/machine-servers.ts';
import {
  checkAuthorizationUrl,
  type ServerSignIn,
  type ServerSignInOptions,
  type ServerSignIns,
} from '../server-sign-ins.ts';
import { SignInError } from '../sign-in.ts';
import { CONFIG_FILE, TOOLS, wantsAccess } from './connectors.ts';
import { API_KEY, CLI_ENV } from './login-file.ts';
import { machineSignIns } from './machine-sign-ins.ts';
import { McpScreen } from './mcp-screen.ts';
import {
  accessOnly,
  authorizationOf,
  clientOf,
  entryOf,
  expiryOf,
  parseKept,
  secretsOf,
  type ServerEntry,
  SIGN_INS_FILE,
} from './server-entry.ts';

const PROGRAM = ['agy'];
/** The page of the server may not wait for ever, and neither does the program's memory of it. */
const WAITS_MS = 5 * 60_000 - 10_000;
const STEP_TIMEOUT_MS = 45_000;
const LOOK_MS = 50;
/** For the files with the tools, which come one after the other. */
const SETTLED_MS = 500;
const MAX_FILE = 1024 * 1024;

const unavailable = (message: string) => new SignInError('unavailable', message);

interface Furnishing {
  entry?: ServerEntry;
  headers?: Record<string, string> | undefined;
  client?: ServerOAuth['client'] | undefined;
}

/** A home with this server, maybe with its sign-in, and nothing else. */
async function furnish(
  home: string,
  { name, url }: RemoteServer,
  { entry, headers, client }: Furnishing = {},
): Promise<void> {
  const settings = { modelProvider: 'gemini', sharedServer: 'off', trustedWorkspaces: [home] };
  await writeHomeFiles(home, [
    {
      path: CONFIG_FILE,
      content: JSON.stringify({
        mcpServers: { [name]: { serverUrl: url, headers, ...(client && { oauth: oauthOf(client) }) } },
      }),
    },
    { path: '.gemini/antigravity-cli/settings.json', content: JSON.stringify(settings) },
    ...(entry ? [{ path: SIGN_INS_FILE, content: JSON.stringify({ [url]: entry }) }] : []),
  ]);
}
const oauthOf = ({ clientId, clientSecret }: NonNullable<ServerOAuth['client']>) => ({
  clientId,
  ...(clientSecret !== null && { clientSecret }),
});
const readFurnished = (home: string) => readObject(join(home, SIGN_INS_FILE), MAX_FILE);

/** No model is asked, but without a key the program wants a login of Google before anything else. */
const environment = ({ home, baseEnv = process.env, proxy }: ServerSignInOptions): Record<string, string> =>
  cleanEnv(baseEnv, {
    HOME: home,
    ...CLI_ENV,
    [API_KEY]: 'none',
    ...(proxy !== undefined && { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: '' }),
  });

/** Opens a conversation without a message, for which the program connects to the server. */
async function whileOpen<T>(options: ServerSignInOptions, look: () => Promise<T | undefined>): Promise<T> {
  const { home, command = PROGRAM, stepTimeoutMs = STEP_TIMEOUT_MS } = options;
  const [program = 'agy', ...leading] = command;
  const child = spawn(program, [...leading, 'acp'], {
    ...{ cwd: home, env: environment(options), detached: true },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => undefined);
  const over = new AbortController();
  for (const event of ['error', 'close']) {
    child.once(event, () => {
      over.abort();
    });
  }
  const send = (id: number, method: string, params: object) => {
    if (child.stdin.writable)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  };
  const reading = (async () => {
    for await (const { id } of readJsonLines(child.stdout)) {
      if (id === 1) send(2, 'session/new', { cwd: home, mcpServers: [] });
    }
  })().catch(() => undefined);
  try {
    send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
    const until = performance.now() + stepTimeoutMs;
    while (performance.now() < until) {
      const found = await look();
      if (found !== undefined) return found;
      if (over.signal.aborted) throw unavailable('Antigravity cannot be started here, or ended too early');
      await sleep(LOOK_MS);
    }
    throw unavailable('Antigravity could not connect to the server in time');
  } finally {
    await killGroup(child);
    await reading;
  }
}

export const antigravityServerSignIns: ServerSignIns = {
  start: async (server, options, oauth) => {
    await furnish(options.home, server, { client: oauth?.client });
    const { home, command = PROGRAM, stepTimeoutMs: timeoutMs = STEP_TIMEOUT_MS, isBlocked } = options;
    const screen = new McpScreen(command, { home, env: environment(options), timeoutMs, isBlocked });
    try {
      const address = new URL(checkAuthorizationUrl(server, await screen.open(server)));
      // The program has no setting for them, and the page of the server only reads the address.
      if (oauth && oauth.scopes.length > 0) address.searchParams.set('scope', oauth.scopes.join(' '));
      const hasClient = Boolean(oauth?.client);
      return signInOf(screen, { server, home, authorizationUrl: address.href, hasClient });
    } catch (error) {
      await screen.end();
      throw error;
    }
  },

  renew: async (server, credential, options) => {
    const { entry } = parseKept(credential);
    if (!entry.token.refresh_token) throw new SignInError('refused', 'the sign-in cannot be renewed');
    // The program renews what is over before it connects.
    const token = { ...entry.token, expiry: new Date(1_000).toISOString() };
    await furnish(options.home, server, { entry: { ...entry, token } });
    const renewed = await whileOpen(options, async () => {
      const file = await readFurnished(options.home);
      // It is being written.
      if (file === undefined) return undefined;
      const now = entryOf(file, server);
      // It forgets what the server does not renew.
      if (!now) return 'refused' as const;
      return now.token.access_token === entry.token.access_token ? undefined : now;
    });
    if (renewed === 'refused') throw new SignInError('refused', 'the server did not renew the sign-in');
    if (renewed.client_id !== entry.client_id || renewed.token_url !== entry.token_url) {
      throw new SignInError('refused', 'the renewed sign-in is not the one that was there before');
    }
    // A server that gives no new one goes on with the old one.
    const refreshToken = renewed.token.refresh_token ?? entry.token.refresh_token;
    return JSON.stringify({
      url: server.url,
      entry: { ...renewed, token: { ...renewed.token, refresh_token: refreshToken } },
    });
  },

  tools: async (server, credential, options) => {
    const headers = credential === null ? undefined : authorizationOf(parseKept(credential).entry);
    // The program does not say why it did not connect.
    if (await wantsAccess(server.url, headers, options.fetch)) {
      throw new SignInError('refused', 'the server wants a sign-in');
    }
    await furnish(options.home, server, { headers });
    const directory = join(options.home, TOOLS, server.name);
    let seen = { files: '', at: 0 };
    return whileOpen(options, async () => {
      const files = await readdir(directory).catch(() => undefined);
      if (!files) return undefined;
      const now = files.join('/');
      if (now !== seen.files || seen.at === 0) seen = { files: now, at: performance.now() };
      if (performance.now() - seen.at < SETTLED_MS) return undefined;
      const tools = await Promise.all(
        files
          .filter((file) => file.endsWith('.json'))
          .map(async (file) => ServerTool.safeParse(await readObject(join(directory, file), MAX_FILE)).data),
      );
      return tools.flatMap((tool) => (tool ? [{ name: tool.name }] : []));
    });
  },

  expiresAt: (credential) => expiryOf(parseKept(credential).entry),
  forMachine: (credential) => JSON.stringify(accessOnly(parseKept(credential))),
  secrets: secretsOf,
  clientOf: (credential) => clientOf(parseKept(credential).entry),
  onMachine: machineSignIns,
};

/** The page of Antigravity shows a code to copy. Its address has the code too, for a moment. */
function codeOf(answer: string, authorizationUrl: string): string {
  const url = URL.parse(answer);
  if (!url) return answer;
  const { searchParams } = url;
  if (searchParams.has('error')) throw new SignInError('refused', 'the server did not let you in');
  const code = searchParams.get('code');
  const state = new URL(authorizationUrl).searchParams.get('state');
  if (!code || searchParams.get('state') !== state) throw notAccepted();
  return code;
}
const notAccepted = () =>
  new SignInError('code_refused', 'the code was not accepted; it works once, and only for this sign-in');
/** The program does not say which of them it was. */
const notAcceptedWithClient = () =>
  new SignInError(
    'client_required',
    'the server did not accept the code, or not the client ID or its client secret',
  );

const signInOf = (
  screen: McpScreen,
  {
    server,
    home,
    authorizationUrl,
    hasClient,
  }: { server: RemoteServer; home: string; authorizationUrl: string; hasClient: boolean },
): ServerSignIn => ({
  authorizationUrl,
  waitsMs: WAITS_MS,
  finish: async (answer) => {
    if (!(await screen.answer(codeOf(answer, authorizationUrl)))) {
      throw hasClient ? notAcceptedWithClient() : notAccepted();
    }
    const entry = entryOf(await readFurnished(home), server);
    if (!entry) throw new SignInError('failed', 'Antigravity said it is signed in, but kept nothing of it');
    return JSON.stringify({ url: server.url, entry });
  },
  end: () => screen.end(),
});
