import { execFile } from 'node:child_process';
import { lstat, mkdir, rename, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { MachineServer } from '@yoke/contracts';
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
  type RemoteDefinition,
  repositoryServers,
  SERVERS_RECORD,
  serversIn,
  type ServerPlan,
  writeRecord,
} from '../cli/machine-servers.ts';
import type { CliHarnessOptions } from '../cli/options.ts';
import { pluginServers } from '../cli/plugins.ts';

const KIND = 'claude-code';
/** What the CLI keeps, also the history of its conversations. */
const MAX_CONFIG = 32 * 1024 * 1024;
const REMOVE_LIMIT_MS = 30_000;

const configDirectory = (place: HarnessPlace): string => join(harnessHome(place, KIND), '.claude');

/** One configuration for the turns and for whoever starts the CLI in a terminal. */
export const configEnv = (place: HarnessPlace): Record<string, string> => ({
  CLAUDE_CONFIG_DIR: configDirectory(place),
});

/** Without the variable the CLI had this file next to the directory. */
export async function adoptOldConfig(home: string): Promise<void> {
  const [before, now] = [join(home, '.claude.json'), join(home, '.claude', '.claude.json')];
  if (await lstat(now).catch(() => undefined)) return;
  if (!(await lstat(before).catch(() => undefined))) return;
  await mkdir(dirname(now), { recursive: true, mode: 0o700 });
  await rename(before, now);
}

const Projects = z.object({ projects: z.record(z.string(), z.unknown()).default({}) });

/** As the CLI looks for them: those for everything, and those for the directory or its repository. */
async function findServers(place: HarnessPlace): Promise<FoundServer[]> {
  const config = await readObject(join(configDirectory(place), '.claude.json'), MAX_CONFIG);
  const directories = await directoriesOf(place.workdir);
  const projects = Projects.safeParse(config).data?.projects ?? {};
  const local = directories.flatMap((directory) => serversIn(projects[directory], 'local'));
  return [
    // The nearest first.
    ...local.filter(({ name }, index) => local.findIndex((one) => one.name === name) === index),
    ...serversIn(config, 'user'),
    ...(await repositoryServers(directories)),
  ];
}

const NOTHING: ServerPlan = { servers: [], used: [] };

/** Decides which servers the turn uses, and writes that down for when it runs. */
export async function planTurn(turn: TurnContext): Promise<ServerPlan> {
  const home = harnessHome(turn, KIND);
  const plugins = pluginServers(turn, KIND).map(({ key }) => key);
  const plan = turn.servers ? planServers(await findServers(turn), turn.servers, plugins) : NOTHING;
  const { reported } = await readRecord(home);
  await writeRecord(home, { planned: plan.servers, reported, plugins });
  return plan;
}

export const planned = async (turn: TurnContext): Promise<MachineServer[]> =>
  turn.servers ? (await readRecord(harnessHome(turn, KIND))).planned : [];

/** The CLI puts variables in, and it has its own login in one. */
export function withoutVariables(
  { url, headers, ...rest }: RemoteDefinition,
  variables: readonly string[],
): RemoteDefinition {
  const reference = new RegExp(`\\$\\{(?:${variables.join('|')})(?::-[^}]*)?\\}`, 'g');
  const clean = (text: string) => text.replace(reference, '');
  return {
    ...{ ...rest, url: clean(url) },
    ...(headers && {
      headers: Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, clean(value)])),
    }),
  };
}

const SignIns = z.object({
  mcpOAuth: z.record(z.string(), z.object({ serverName: z.string(), accessToken: z.string().default('') })),
});
/** The names of servers that somebody has signed in to since the last turn. Nothing else leaves this function. */
async function signedInSince(place: HarnessPlace): Promise<Set<string>> {
  const path = join(configDirectory(place), '.credentials.json');
  const changedAt = (file: string) =>
    stat(file)
      .then(({ mtimeMs }) => mtimeMs)
      .catch(() => 0);
  const before = await changedAt(join(harnessHome(place, KIND), SERVERS_RECORD));
  if ((await changedAt(path)) <= before) return new Set();
  const entries = Object.values(SignIns.safeParse(await readObject(path, 1024 * 1024)).data?.mcpOAuth ?? {});
  return new Set(entries.flatMap(({ serverName, accessToken }) => (accessToken ? [serverName] : [])));
}

export function ownServers(options: CliHarnessOptions): OwnServers {
  return {
    shellEnv: configEnv,
    list: async (place, use) => {
      const { reported, plugins } = await readRecord(harnessHome(place, KIND));
      const { servers } = planServers(await findServers(place), use, plugins);
      const names = await signedInSince(place);
      return asLastSeen(servers, reported).map((server) =>
        // Somebody signed in since.
        server.state === 'needs_sign_in' && names.has(server.name) ? { ...server, state: 'new' } : server,
      );
    },
    remove: async (place, { name, origin }) => {
      const found = (await findServers(place)).some((one) => one.name === name && one.origin === origin);
      if (!found) return false;
      const [command, ...leading] = options.command ?? ['claude'];
      const run = (...args: string[]) =>
        promisify(execFile)(command, [...leading, 'mcp', ...args], {
          cwd: place.workdir,
          env: {
            ...cleanEnv(options.baseEnv ?? process.env, configEnv(place)),
            HOME: harnessHome(place, KIND),
          },
          timeout: REMOVE_LIMIT_MS,
        });
      // It only knows the sign-in of a server that it still has. There may be none.
      await run('logout', name).catch(() => undefined);
      await run('remove', name, '--scope', origin);
      return true;
    },
  };
}
