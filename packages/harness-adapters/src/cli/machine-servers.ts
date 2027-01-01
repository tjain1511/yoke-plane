import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type MachineServer,
  MachineServerName,
  MAX_MACHINE_SERVERS,
  MachineServer as MachineServerSchema,
  type ServerOrigin,
  type ServerUse,
} from '@yoke/contracts';
import { z } from 'zod';
import { writeHomeFiles } from './home.ts';
import { GATEWAY } from './turn-output.ts';

/**
 * The MCP servers that a harness has in its own configuration on the machine (ADR 0053): which of them a
 * turn uses, and what people see of them. Where they are written differs by harness, and is not in here.
 */

const text = z.string().max(20_000);
const Stdio = z.object({
  type: z.literal('stdio').optional(),
  command: text.min(1),
  args: z.array(text).max(500).default([]),
  env: z.record(z.string(), text).default({}),
});
const Remote = z.object({
  type: z.preprocess((type) => (type === 'streamable-http' ? 'http' : type), z.enum(['http', 'sse', 'ws'])),
  url: text.min(1),
  headers: z.record(z.string(), text).optional(),
  oauth: z.record(z.string(), z.unknown()).optional(),
  timeout: z.number().optional(),
});
export type StdioDefinition = z.infer<typeof Stdio>;
export type RemoteDefinition = z.infer<typeof Remote>;
export type ServerDefinition = StdioDefinition | RemoteDefinition;

export const isRemote = (definition: ServerDefinition): definition is RemoteDefinition => 'url' in definition;

/** A server as a configuration has it. */
export interface FoundServer {
  name: string;
  origin: ServerOrigin;
  definition: unknown;
  /** Why the harness could not use it. */
  refusal?: string | undefined;
}

/** One that a turn uses. */
export interface UsedServer {
  name: string;
  definition: ServerDefinition;
}

export interface ServerPlan {
  /** All that there are, as people see them. */
  servers: MachineServer[];
  used: UsedServer[];
}

const MAX_REPOSITORY_FILE = 256 * 1024;
const MAX_TARGET = 2_000;
const ServerFile = z.object({ mcpServers: z.record(z.string(), z.unknown()).default({}) });

/** The first wins over one with the same name after it. */
const ORDER: readonly ServerOrigin[] = ['local', 'user', 'repository'];

/** How a name is in the names of tools, where small and capital letters are not told apart either. */
const alike = (name: string): string => name.replace(/[^\w-]/g, '_').toLowerCase();

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : typeof value === 'object' && value !== null
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, inner]) => [key, sorted(inner)]),
        )
      : value;
const digestOf = (name: string, definition: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify([name, sorted(definition)]))
    .digest('hex');

/** An address without what may be secret in it. */
export function plainAddress(url: string): string {
  const [, scheme, host, path = ''] = /^([\w+.-]+:\/\/)(?:[^/?#]*@)?([^/?#]*)([^?#]*)/.exec(url) ?? [];
  return scheme !== undefined && host !== undefined ? `${scheme}${host}${path}` : 'an address';
}
/** What a server or a harness says about a failure, without what an address in it may hold. */
export const plainProblem = (problem: string): string =>
  problem
    .replace(/\b(?:https?|wss?):\/\/[^\s"'<>]+/g, plainAddress)
    .trim()
    .replace(/\.$/, '')
    .slice(0, 500);

const word = (part: string): string => (/^[\w@%+=:,./${}-]+$/.test(part) ? part : JSON.stringify(part));

function targetOf(definition: ServerDefinition, origin: ServerOrigin): string {
  // Somebody has to decide about it, and a repository has no secrets of that person.
  if (origin === 'repository') {
    if (isRemote(definition)) {
      const headers = Object.entries(definition.headers ?? {}).map(([name, value]) => `${name}: ${value}`);
      return [definition.url, ...headers].join('\n');
    }
    const variables = Object.entries(definition.env).map(([name, value]) => `${name}=${word(value)}`);
    return [...variables, ...[definition.command, ...definition.args].map(word)].join(' ');
  }
  return isRemote(definition) ? plainAddress(definition.url) : basename(definition.command);
}

/** Why no turn can use it, or null. */
function refusalOf({ name, definition, refusal }: FoundServer): string | null {
  if (!MachineServerName.safeParse(name).success) {
    return 'its name may only have letters, digits, hyphens and underscores';
  }
  // The name of a tool says which server it is of, and the rules go by that.
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(`mcp__${name}__x`) ?? [];
  if (server !== name || tool !== 'x') return 'its name cannot be told from that of a tool';
  if (typeof definition === 'object' && definition !== null && 'headersHelper' in definition) {
    return 'a command that makes its headers is not supported';
  }
  return refusal ?? null;
}

/** Names that the rules for tools use for something else. */
const RESERVED = new Set([GATEWAY, 'claude-code', 'codex', 'antigravity', 'fake']);

/** Decides about each server that was found. `plugins`: the names of servers that plugins bring. */
export function planServers(
  found: readonly FoundServer[],
  use: ServerUse,
  plugins: readonly string[],
): ServerPlan {
  const taken = new Set(use.taken.map(alike));
  const ofPlugins = new Set(plugins.map(alike));
  const names = new Set<string>();
  const used: UsedServer[] = [];
  const servers = [...found]
    .filter(({ origin }) => origin !== 'repository' || use.repository !== null)
    .sort((a, b) => ORDER.indexOf(a.origin) - ORDER.indexOf(b.origin))
    .slice(0, MAX_MACHINE_SERVERS)
    .map((one): MachineServer => {
      const { name, origin } = one;
      const parsed = z.union([Stdio, Remote]).safeParse(one.definition);
      const definition = parsed.data;
      const target = definition ? targetOf(definition, origin) : '';
      // What somebody added may have a secret in it, which a digest of it could give away.
      const digest = digestOf(name, origin === 'repository' ? one.definition : [origin, target]);
      const as = (state: MachineServer['state'], problem: string | null = null): MachineServer => ({
        ...{ name: name.slice(0, 100), origin, target: target.slice(0, MAX_TARGET), digest, state, problem },
        transport: definition && isRemote(definition) ? definition.type : 'stdio',
        tools: null,
      });
      const key = alike(name);
      const refusal = refusalOf(one);
      if (refusal !== null) return as('refused', refusal);
      if (!definition) return as('refused', 'its definition is not understood');
      if (origin === 'repository' && target.length > MAX_TARGET) {
        return as('refused', 'its definition is too long to be shown');
      }
      if (RESERVED.has(key)) return as('refused', 'its name is used by the platform');
      if (taken.has(key)) return as('shadowed', 'the connector of this session with the same name is used');
      if (ofPlugins.has(key)) return as('shadowed', 'a plugin of this session has a server with this name');
      if (names.has(key)) return as('shadowed', 'another server on this machine has the same name');
      if (origin === 'repository' && use.repository !== 'all' && !use.repository?.includes(digest)) {
        return as('offered');
      }
      names.add(key);
      used.push({ name, definition });
      return as('new');
    });
  return { servers, used };
}

/** An object in a JSON file. Undefined: there is none that can be read. */
export async function readObject(path: string, maxBytes: number): Promise<unknown> {
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.size > maxBytes) return undefined;
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

export const serversIn = (file: unknown, origin: ServerOrigin): FoundServer[] =>
  Object.entries(ServerFile.safeParse(file).data?.mcpServers ?? {}).map(([name, definition]) => ({
    ...{ name, origin, definition },
  }));

/** The directory of the turn and those above it, up to the top of its repository. Without one only itself. */
export async function directoriesOf(workdir: string): Promise<string[]> {
  const start = await realpath(workdir).catch(() => workdir);
  const directories: string[] = [];
  for (let directory = start; ; directory = dirname(directory)) {
    directories.push(directory);
    if (await lstat(join(directory, '.git')).catch(() => undefined)) return directories;
    if (dirname(directory) === directory) return [start];
  }
}

/** What files of the repository name, in the format that several harnesses read. The nearest file wins. */
export async function repositoryServers(directories: readonly string[]): Promise<FoundServer[]> {
  const files = await Promise.all(
    directories.map((directory) => readObject(join(directory, '.mcp.json'), MAX_REPOSITORY_FILE)),
  );
  const all = files.flatMap((file) => serversIn(file, 'repository'));
  return all.filter(({ name }, index) => all.findIndex((one) => one.name === name) === index);
}

// ------------------------------------------------------------------ What the last turn saw

/** In the home of the harness: what this turn plans, and what was told last. */
export const SERVERS_RECORD = 'yoke-servers.json';
const Record = z.object({
  planned: z.array(MachineServerSchema).default([]),
  reported: z.array(MachineServerSchema).default([]),
  /** The names of servers that plugins of the turn brought. */
  plugins: z.array(z.string()).default([]),
});
export type ServersRecord = z.infer<typeof Record>;

export async function readRecord(home: string): Promise<ServersRecord> {
  const file = await readObject(join(home, SERVERS_RECORD), 1024 * 1024);
  return Record.safeParse(file).data ?? { planned: [], reported: [], plugins: [] };
}

export const writeRecord = (home: string, record: ServersRecord): Promise<void> =>
  writeHomeFiles(home, [{ path: SERVERS_RECORD, content: JSON.stringify(record) }]);

/** Gives how they are to `tell` when that is not what was told last. */
export async function reportServers(
  home: string,
  servers: MachineServer[],
  tell: (servers: MachineServer[]) => void,
): Promise<void> {
  const record = await readRecord(home);
  if (isDeepStrictEqual(record.reported, servers)) return;
  tell(servers);
  await writeRecord(home, { ...record, reported: servers });
}

/** With what the last turn saw of those that are still the same. */
export const asLastSeen = (
  servers: readonly MachineServer[],
  reported: readonly MachineServer[],
): MachineServer[] =>
  servers.map((server) => {
    const last = reported.find(({ digest, origin }) => digest === server.digest && origin === server.origin);
    const isSeen = last && ['connected', 'needs_sign_in', 'failed'].includes(last.state);
    return server.state === 'new' && isSeen ? last : server;
  });
