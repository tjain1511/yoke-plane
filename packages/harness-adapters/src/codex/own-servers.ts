import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { lstat, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { MachineServer, ServerOrigin } from '@yoke/contracts';
import { parse } from 'smol-toml';
import { z } from 'zod';
import type { HarnessPlace, OwnServers, TurnContext } from '../adapter.ts';
import { cleanEnv } from '../clean-env.ts';
import { harnessHome } from '../cli/home.ts';
import {
  asLastSeen,
  directoriesOf,
  type FoundServer,
  planServers,
  readObject,
  readRecord,
  SERVERS_RECORD,
  type ServerPlan,
  writeRecord,
} from '../cli/machine-servers.ts';
import type { CliHarnessOptions } from '../cli/options.ts';
import { pluginServers } from '../cli/plugins.ts';
import { asCredentials, CREDENTIALS_FILE, parseEntry } from './server-entry.ts';

const KIND = 'codex';
const CONFIG = 'config.toml';
const MAX_CONFIG = 1024 * 1024;
const MAX_REPOSITORY_FILE = 256 * 1024;
/** A machine has no keyring, and without this Codex fails to forget a sign-in there. */
const IN_A_FILE = 'mcp_oauth_credentials_store = "file"';
const REMOVE_LIMIT_MS = 30_000;

/**
 * The folder of Codex for whoever starts it in a terminal. Codex has one file for all its settings, and a turn
 * needs its own there, with the address of the gateway in it. So turns have another folder, and read from this
 * one what people added.
 */
export const ownDirectory = (place: HarnessPlace): string =>
  join(harnessHome(place, KIND), '.codex-terminal');

// ------------------------------------------------------------------ Definitions

const text = z.string().max(20_000);
const texts = z.array(text).max(500);
const Variable = z.string().regex(/^[A-Za-z_]\w*$/);
const seconds = z.number().positive().max(86_400);
const Common = {
  startup_timeout_sec: seconds.optional(),
  tool_timeout_sec: seconds.optional(),
  enabled_tools: texts.optional(),
  disabled_tools: texts.optional(),
};
/**
 * What a turn takes over of a definition. Left out is what would allow a tool without the platform, end the turn
 * when the server does not start, or give the server the login of Codex.
 */
const Stdio = z.object({
  ...Common,
  url: z.undefined().optional(),
  command: text.min(1),
  args: texts.optional(),
  env: z.record(z.string().regex(/^[^=\0]+$/), text).optional(),
  env_vars: z
    .array(
      z.union([
        Variable,
        z.object({ name: Variable, source: z.literal('local').optional() }).transform(({ name }) => name),
      ]),
    )
    .max(500)
    .optional(),
  cwd: text.optional(),
});
const Remote = z.object({
  ...Common,
  command: z.undefined().optional(),
  url: text.refine((url) => URL.canParse(url)),
  bearer_token_env_var: Variable.optional(),
  http_headers: z.record(text, text).optional(),
  env_http_headers: z.record(text, Variable).optional(),
  scopes: texts.optional(),
  oauth_resource: text.optional(),
  oauth: z.object({ client_id: text.optional(), client_secret: text.optional() }).optional(),
});
type Definition = z.infer<typeof Stdio> | z.infer<typeof Remote>;

const Flags = z.looseObject({
  enabled: z.boolean().default(true),
  auth: z.unknown().optional(),
  http_headers_helper: z.unknown().optional(),
  environment_id: z.unknown().optional(),
  cwd: z.unknown().optional(),
});

interface CodexServer extends FoundServer {
  /** As Codex reads it. */
  config: Definition | undefined;
}

/** In the words that other harnesses have for it, which people are shown. `raw` is for the digest. */
function inCommonWords(config: Definition, raw: unknown): object {
  const reference = (name: string) => `\${${name}}`;
  if (config.command !== undefined) {
    const given = (config.env_vars ?? []).map((name) => [name, reference(name)] as const);
    const { command, args = [], env } = config;
    return { command, args, env: { ...Object.fromEntries(given), ...env }, raw };
  }
  const {
    url,
    http_headers: headers,
    env_http_headers: fromVariables = {},
    bearer_token_env_var: token,
  } = config;
  const filled = Object.entries(fromVariables).map(
    ([name, variable]) => [name, reference(variable)] as const,
  );
  const bearer = token !== undefined && { Authorization: `Bearer ${reference(token)}` };
  return { type: 'http', url, headers: { ...headers, ...Object.fromEntries(filled), ...bearer }, raw };
}

function toFound(name: string, origin: ServerOrigin, raw: unknown): CodexServer[] {
  const flags = Flags.safeParse(raw).data;
  if (flags?.enabled === false) return [];
  const config = z.union([Stdio, Remote]).safeParse(raw).data;
  const refusal =
    flags?.auth === 'chatgpt'
      ? 'it wants the login of the harness'
      : flags?.http_headers_helper !== undefined
        ? 'a command that makes its headers is not supported'
        : ![undefined, 'local'].includes(flags?.environment_id as string | undefined)
          ? 'it is not for this machine'
          : origin === 'repository' && flags?.cwd !== undefined
            ? 'a directory of its own to run in is not supported'
            : undefined;
  return [{ name, origin, definition: config && inCommonWords(config, raw), refusal, config }];
}

// ------------------------------------------------------------------ Where they are

const File = z.looseObject({ mcp_servers: z.record(z.string(), z.unknown()).default({}) });

async function serversIn(path: string, origin: ServerOrigin, maxBytes: number): Promise<CodexServer[]> {
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.size > maxBytes) return [];
    const servers = File.parse(parse(await readFile(path, 'utf8'))).mcp_servers;
    return Object.entries(servers).flatMap(([name, raw]) => toFound(name, origin, raw));
  } catch {
    // There is none, or Codex could not read it either.
    return [];
  }
}

/** What people added, and what files of the repository name. Codex itself does not get to read the latter. */
async function findServers(place: HarnessPlace): Promise<CodexServer[]> {
  const files = (await directoriesOf(place.workdir)).map((directory) =>
    serversIn(join(directory, '.codex', CONFIG), 'repository', MAX_REPOSITORY_FILE),
  );
  const offered = (await Promise.all(files)).flat();
  return [
    ...(await serversIn(join(ownDirectory(place), CONFIG), 'user', MAX_CONFIG)),
    // The nearest first.
    ...offered.filter(({ name }, index) => offered.findIndex((one) => one.name === name) === index),
  ];
}

// ------------------------------------------------------------------ For a turn

/** The servers that the turn uses, by name. */
export type UsedServers = Record<string, Definition>;

/** Decides which servers the turn uses, and writes that down for when it runs. */
export async function planTurn(turn: TurnContext): Promise<UsedServers> {
  const home = harnessHome(turn, KIND);
  const plugins = pluginServers(turn, KIND).map(({ key }) => key);
  const found = turn.servers ? await findServers(turn) : [];
  const plan: ServerPlan = turn.servers
    ? planServers(found, turn.servers, plugins)
    : { servers: [], used: [] };
  const { reported } = await readRecord(home);
  await writeRecord(home, { planned: plan.servers, reported, plugins });
  return Object.fromEntries(
    plan.servers
      .filter(({ state }) => state === 'new')
      .flatMap(({ name, origin }) => {
        const config = found.find((one) => one.name === name && one.origin === origin)?.config;
        return config ? [[name, config]] : [];
      }),
  );
}

export const planned = async (turn: TurnContext): Promise<MachineServer[]> =>
  turn.servers ? (await readRecord(harnessHome(turn, KIND))).planned : [];

// ------------------------------------------------------------------ For people

/** The names of servers that somebody has signed in to since the last turn. Nothing else leaves this function. */
async function signedInSince(place: HarnessPlace): Promise<Set<string>> {
  const path = join(ownDirectory(place), CREDENTIALS_FILE);
  const changedAt = (file: string) =>
    stat(file)
      .then(({ mtimeMs }) => mtimeMs)
      .catch(() => 0);
  const before = await changedAt(join(harnessHome(place, KIND), SERVERS_RECORD));
  if ((await changedAt(path)) <= before) return new Set();
  const entries = Object.values(asCredentials(await readObject(path, MAX_CONFIG))).map(parseEntry);
  return new Set(entries.flatMap((entry) => (entry?.access_token ? [entry.server_name] : [])));
}

export function ownServers(options: CliHarnessOptions): OwnServers {
  return {
    shellEnv: (place) => {
      const directory = ownDirectory(place);
      // Codex does not start when the variable names a folder that is not there.
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      try {
        writeFileSync(join(directory, CONFIG), `${IN_A_FILE}\n`, { flag: 'wx', mode: 0o600 });
      } catch {
        // There is one, or the program in the terminal is going to say what is wrong.
      }
      return { CODEX_HOME: directory };
    },
    list: async (place, use) => {
      const { reported, plugins } = await readRecord(harnessHome(place, KIND));
      const { servers } = planServers(await findServers(place), use, plugins);
      const names = await signedInSince(place);
      return asLastSeen(servers, reported).map((server) =>
        server.state === 'needs_sign_in' && names.has(server.name) ? { ...server, state: 'new' } : server,
      );
    },
    remove: async (place, { name, origin }) => {
      const found = (await findServers(place)).some((one) => one.name === name && one.origin === origin);
      if (!found) return false;
      const [command, ...leading] = options.command ?? ['codex'];
      const run = (...args: string[]) =>
        promisify(execFile)(command, [...leading, '-c', IN_A_FILE, 'mcp', ...args], {
          cwd: place.workdir,
          env: {
            ...cleanEnv(options.baseEnv ?? process.env, { CODEX_HOME: ownDirectory(place) }),
            HOME: harnessHome(place, KIND),
          },
          timeout: REMOVE_LIMIT_MS,
        });
      // It only knows the sign-in of a server that it still has. There may be none.
      await run('logout', name).catch(() => undefined);
      await run('remove', name);
      return true;
    },
  };
}
