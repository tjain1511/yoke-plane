import { execFile } from 'node:child_process';
import { lstat, mkdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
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
  type ServerPlan,
  serversIn,
  writeRecord,
} from '../cli/machine-servers.ts';
import type { CliHarnessOptions } from '../cli/options.ts';
import { pluginServers } from '../cli/plugins.ts';
import { CONFIG_FILE, wantsAccess } from './connectors.ts';
import { CLI_ENV } from './login-file.ts';
import { ANTIGRAVITY } from './permissions.ts';
import { repositoryServersOf, toFound } from './repository.ts';
import { authorizationOf, entryOf, SIGN_INS_FILE } from './server-entry.ts';

/**
 * The CLI has no variable for its folder, which is `.gemini` in HOME. A turn has a HOME of its own, where it
 * puts hooks, rules and the login of the platform, which must not be in the one of a person. So the servers
 * and the sign-ins to them stay where the CLI has them for the person, and the turns use them from there.
 */

const MAX_CONFIG = 32 * 1024 * 1024;
const MAX_SIGN_INS = 1024 * 1024;
const REMOVE_LIMIT_MS = 30_000;

/** HOME of the shells on the machine. Undefined where files in it are those of the repository. */
async function personHome(place: HarnessPlace, options: CliHarnessOptions): Promise<string | undefined> {
  const { HOME } = options.baseEnv ?? process.env;
  const home = HOME === undefined ? undefined : await realpath(HOME).catch(() => undefined);
  if (home === undefined) return undefined;
  const top = (await directoriesOf(place.workdir)).at(-1) ?? place.workdir;
  const isRepository = await lstat(join(top, '.git')).then(
    () => true,
    () => false,
  );
  return isRepository && !relative(top, home).startsWith('..') ? undefined : home;
}

/** What a server of a person may have beside what every harness knows, in the words of the CLI. */
const More = z.object({
  cwd: z.string().optional(),
  enabledTools: z.array(z.string()).optional(),
  disabledTools: z.array(z.string()).optional(),
});

async function findServers(place: HarnessPlace, options: CliHarnessOptions): Promise<FoundServer[]> {
  const home = await personHome(place, options);
  const config = home === undefined ? undefined : await readObject(join(home, CONFIG_FILE), MAX_CONFIG);
  return [...serversIn(config, 'user').flatMap(toFound), ...(await repositoryServersOf(place))];
}

export interface TurnPlan extends ServerPlan {
  /** By name. For the configuration of the turn. */
  more: Record<string, z.infer<typeof More>>;
}

/** Decides which servers the turn uses, and writes that down for when it runs. */
export async function planTurn(turn: TurnContext, options: CliHarnessOptions): Promise<TurnPlan> {
  const home = harnessHome(turn, ANTIGRAVITY);
  const plugins = pluginServers(turn, ANTIGRAVITY).map(({ key }) => key);
  const found = turn.servers ? await findServers(turn, options) : [];
  const plan = turn.servers ? planServers(found, turn.servers, plugins) : { servers: [], used: [] };
  const { reported } = await readRecord(home);
  await writeRecord(home, { planned: plan.servers, reported, plugins });
  const isUsed = ({ name, origin }: FoundServer) =>
    plan.servers.some((one) => one.name === name && one.origin === origin && one.state === 'new');
  const more = found
    .filter((one) => one.origin === 'user' && isUsed(one))
    .map(({ name, definition }) => [name, More.safeParse(definition).data ?? {}] as const);
  await linkSignIns(turn, options);
  return { ...plan, more: Object.fromEntries(more) };
}

/**
 * The turn and the terminals have one file with sign-ins. The CLI follows the link, and locks the file that it
 * leads to, so that two of them never renew the same sign-in at once.
 */
async function linkSignIns(turn: TurnContext, options: CliHarnessOptions): Promise<void> {
  const link = join(harnessHome(turn, ANTIGRAVITY), SIGN_INS_FILE);
  await rm(link, { force: true });
  const home = turn.servers && (await personHome(turn, options));
  if (home === undefined) return;
  const file = join(home, SIGN_INS_FILE);
  if (!(await lstat(file).catch(() => undefined))) return;
  await mkdir(dirname(link), { recursive: true, mode: 0o700 });
  await symlink(file, link);
}

export const planned = async (turn: TurnContext): Promise<MachineServer[]> =>
  turn.servers ? (await readRecord(harnessHome(turn, ANTIGRAVITY))).planned : [];

const Remote = z.object({ url: z.string(), headers: z.record(z.string(), z.string()).optional() });
const signInsOf = (home: string | undefined) =>
  home === undefined ? undefined : readObject(join(home, SIGN_INS_FILE), MAX_SIGN_INS);

/** How one is that did not answer. The CLI does not tell. */
export async function whyMissing(
  turn: TurnContext,
  options: CliHarnessOptions,
  server: MachineServer,
): Promise<MachineServer> {
  const found = (await findServers(turn, options)).find(
    ({ name, origin }) => name === server.name && origin === server.origin,
  );
  const remote = Remote.safeParse(found?.definition).data;
  if (remote) {
    const entry = entryOf(await signInsOf(await personHome(turn, options)), remote);
    const headers = { ...remote.headers, ...(entry && authorizationOf(entry)) };
    if (await wantsAccess(remote.url, headers)) return { ...server, state: 'needs_sign_in' };
  }
  return { ...server, state: 'failed', problem: 'it did not answer in time' };
}

export function ownServers(options: CliHarnessOptions): OwnServers {
  return {
    shellEnv: () => ({}),
    list: async (place, use) => {
      const { reported, plugins } = await readRecord(harnessHome(place, ANTIGRAVITY));
      const found = await findServers(place, options);
      const signIns = await signInsOf(await personHome(place, options));
      const isSignedIn = ({ name, origin }: MachineServer) => {
        const one = found.find((other) => other.name === name && other.origin === origin);
        const remote = Remote.safeParse(one?.definition).data;
        return remote !== undefined && entryOf(signIns, remote) !== undefined;
      };
      return asLastSeen(planServers(found, use, plugins).servers, reported).map((server) =>
        // Somebody signed in since. The CLI forgets a sign-in that a server refuses.
        server.state === 'needs_sign_in' && isSignedIn(server) ? { ...server, state: 'new' } : server,
      );
    },
    remove: async (place, { name, origin }) => {
      const home = await personHome(place, options);
      if (home === undefined || origin !== 'user') return false;
      const servers = async () => serversIn(await readObject(join(home, CONFIG_FILE), MAX_CONFIG), 'user');
      const removed = (await servers()).find((one) => one.name === name);
      if (!removed) return false;
      const [command, ...leading] = options.command ?? ['agy'];
      await promisify(execFile)(command, [...leading, 'mcp', 'remove', name], {
        cwd: home,
        env: { ...cleanEnv(options.baseEnv ?? process.env, CLI_ENV), HOME: home },
        timeout: REMOVE_LIMIT_MS,
      });
      const urls = (await servers()).flatMap(toFound).map(urlOf);
      const url = toFound(removed).map(urlOf)[0];
      if (url !== undefined && !urls.includes(url)) await forgetSignIn(home, url);
      return true;
    },
  };
}

const urlOf = ({ definition }: FoundServer): string | undefined => Remote.safeParse(definition).data?.url;

/** The CLI leaves it there when its server is removed. */
async function forgetSignIn(home: string, url: string): Promise<void> {
  const path = join(home, SIGN_INS_FILE);
  const file = z.record(z.string(), z.unknown()).safeParse(await readObject(path, MAX_SIGN_INS)).data;
  if (!file || !Object.hasOwn(file, url)) return;
  const others = Object.entries(file).filter(([key]) => key !== url);
  const temporary = `${path}.yoke`;
  await writeFile(temporary, JSON.stringify(Object.fromEntries(others)), { mode: 0o600 });
  await rename(temporary, path);
}
