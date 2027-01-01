import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { HarnessPlace } from '../adapter.ts';
import { cleanEnv } from '../clean-env.ts';
import { harnessHome, removeHomeFiles, writeHomeFiles } from '../cli/home.ts';
import { directoriesOf, type FoundServer, readObject, serversIn } from '../cli/machine-servers.ts';
import { withVariables } from '../cli/plugins.ts';
import { LOGIN_VARIABLES } from './login-file.ts';
import { ANTIGRAVITY } from './permissions.ts';

/**
 * Antigravity starts what files of a repository name, in every mode and without a question: MCP servers,
 * and the hooks, servers and agents of plugins. It reads them again whenever they change, has no switch that
 * turns them off, and prefers them to what has the same name in HOME. So they are not there while it runs.
 */

/** Its folder for customizations, and the other names that it knows for it. */
const ROOTS = ['.agents', '.agent', '_agents', '_agent'];
const SERVERS = 'mcp_config.json';
/** In such a folder: what names programs, or other files that do. Agents can have servers and hooks. */
const PROGRAMS = [
  ...[SERVERS, 'hooks.json', 'plugins.json', 'agents.json', 'workflows.json', 'agents', 'workflows'],
];
/** What makes a folder a plugin, and names its programs. The rest stays, because a server may need it. */
const PLUGIN_MARKS = [
  ...[SERVERS, 'mcp.json', 'hooks.json'],
  ...['plugin.json', '.antigravity-plugin', '.gemini-plugin', '.claude-plugin', 'gemini-extension.json'],
];
/** Names another such folder, and variables for the environment. */
const PROJECT_FILE = ['.gemini', 'config.json'] as const;
const MAX_FILE = 256 * 1024;

const kindOf = async (path: string): Promise<'link' | 'directory' | 'file' | undefined> => {
  const found = await lstat(path).catch(() => undefined);
  if (!found) return undefined;
  return found.isSymbolicLink() ? 'link' : found.isDirectory() ? 'directory' : 'file';
};
const entriesOf = (path: string): Promise<string[]> => readdir(path).catch(() => []);

/** What is there of it, from `directory`. Of what is behind a link only the link. */
async function programsIn(directory: string): Promise<string[]> {
  const found: string[] = [];
  const visit = async (path: string, inside?: () => Promise<void>): Promise<void> => {
    const kind = await kindOf(join(directory, path));
    if (kind === undefined) return;
    if (kind === 'directory' && inside) await inside();
    else if (kind === 'link' || !inside) found.push(path);
  };
  const each = async (names: readonly string[], work: (name: string) => Promise<void>) => {
    for (const name of names) await work(name);
  };
  await visit(PROJECT_FILE[0], () => visit(PROJECT_FILE.join('/')));
  await each(ROOTS, (root) =>
    visit(root, async () => {
      await each(PROGRAMS, (name) => visit(`${root}/${name}`));
      const plugins = `${root}/plugins`;
      await visit(plugins, async () => {
        await each(await entriesOf(join(directory, plugins)), (plugin) =>
          visit(`${plugins}/${plugin}`, () =>
            each(PLUGIN_MARKS, (mark) => visit(`${plugins}/${plugin}/${mark}`)),
          ),
        );
      });
    }),
  );
  return found;
}

// ------------------------------------------------------------------ The servers among them

const Definition = z.looseObject({
  command: z.string().optional(),
  url: z.string().optional(),
  serverUrl: z.string().optional(),
  disabled: z.boolean().optional(),
  cwd: z.string().optional(),
});

/** In the words that other harnesses have for it. */
function toFound(server: FoundServer): FoundServer[] {
  const definition = Definition.safeParse(server.definition).data;
  if (!definition) return [server];
  const { disabled, serverUrl, url = serverUrl, ...rest } = definition;
  if (disabled) return [];
  if (rest.cwd !== undefined) {
    return [{ ...server, definition: rest, refusal: 'a directory of its own to run in is not supported' }];
  }
  // The CLI has it in its environment, and puts variables in.
  if (
    url !== undefined &&
    LOGIN_VARIABLES.some((name) => JSON.stringify(rest).includes(name) || url.includes(name))
  ) {
    return [{ ...server, definition: rest, refusal: 'it refers to the login of the harness' }];
  }
  return [{ ...server, definition: url === undefined ? rest : { ...rest, type: 'http', url } }];
}

const filled = (value: unknown, variables: Record<string, string>): unknown =>
  typeof value === 'string'
    ? withVariables(value, variables)
    : Array.isArray(value)
      ? value.map((one) => filled(one, variables))
      : typeof value === 'object' && value !== null
        ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, filled(one, variables)]))
        : value;

async function serversOf(directories: readonly string[]): Promise<FoundServer[]> {
  const all: FoundServer[] = [];
  for (const root of directories.flatMap((directory) => ROOTS.map((name) => join(directory, name)))) {
    if ((await kindOf(root)) !== 'directory') continue;
    all.push(...serversIn(await readObject(join(root, SERVERS), MAX_FILE), 'repository'));
    const plugins = join(root, 'plugins');
    if ((await kindOf(plugins)) !== 'directory') continue;
    for (const plugin of await entriesOf(plugins)) {
      const directory = join(plugins, plugin);
      if ((await kindOf(directory)) !== 'directory') continue;
      const servers = serversIn(await readObject(join(directory, SERVERS), MAX_FILE), 'repository');
      const variables = { PLUGIN_ROOT: directory };
      all.push(
        ...servers.map(({ name, definition, origin }) => ({
          ...{ name: `${plugin}_${name}`, origin, definition: filled(definition, variables) },
        })),
      );
    }
  }
  const first = all.filter(({ name }, index) => all.findIndex((one) => one.name === name) === index);
  return first.flatMap(toFound);
}

/** What the repository offers, also while it is set aside. */
export async function repositoryServersOf(place: HarnessPlace): Promise<FoundServer[]> {
  const aside = await readAside(harnessHome(place, ANTIGRAVITY));
  return aside?.servers ?? serversOf(await directoriesOf(place.workdir));
}

// ------------------------------------------------------------------ Setting them aside

/** In the home of the harness, for as long as something is set aside. */
const RECORD = 'yoke-set-aside.json';
const Aside = z.object({
  servers: z.array(
    z.object({
      name: z.string(),
      origin: z.literal('repository'),
      definition: z.unknown(),
      refusal: z.string().optional(),
    }),
  ),
  moved: z.array(z.object({ from: z.string(), to: z.string() })),
  /** How git was told which files belong into the working tree. Null: not by anybody. */
  git: z
    .object({
      top: z.string(),
      file: z.string(),
      patterns: z.string().nullable(),
      sparse: z.string().nullable(),
      cone: z.string().nullable(),
    })
    .nullable(),
});
type Aside = z.infer<typeof Aside>;
type Sparse = NonNullable<Aside['git']>;

const readAside = async (home: string): Promise<Aside | undefined> =>
  Aside.safeParse(await readObject(join(home, RECORD), 64 * 1024 * 1024)).data;
const writeAside = (home: string, aside: Aside): Promise<void> =>
  writeHomeFiles(home, [{ path: RECORD, content: JSON.stringify(aside) }]);

const GIT_LIMIT_MS = 60_000;
/** Runs nothing that the repository or its configuration brings. */
async function git(top: string, ...args: string[]): Promise<string> {
  const safe = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
  const env = cleanEnv(process.env, { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' });
  const limits = { timeout: GIT_LIMIT_MS, maxBuffer: 16 * 1024 * 1024 };
  return (await promisify(execFile)('git', [...safe, ...args], { cwd: top, env, ...limits })).stdout;
}
const SPARSE = 'core.sparseCheckout';
const CONE = 'core.sparseCheckoutCone';
const configOf = (top: string, key: string): Promise<string | null> =>
  git(top, 'config', '--get', key).then(
    (value) => value.trim(),
    () => null,
  );
/** Git keeps these for each working tree once somebody has used `git sparse-checkout`. */
const setConfig = async (top: string, key: string, value: string | null): Promise<void> => {
  const scope = (await configOf(top, 'extensions.worktreeConfig')) === 'true' ? '--worktree' : '--local';
  if (value !== null) await git(top, 'config', scope, key, value);
  // There may be none any more.
  else await git(top, 'config', scope, '--unset-all', key).catch(() => undefined);
};

/** Another git may be at work in the same repository. */
async function reapply(top: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await git(top, 'sparse-checkout', 'reapply');
      return;
    } catch (error) {
      if (attempt === 5) throw error;
      await sleep(attempt * 100);
    }
  }
}

const literal = (path: string): string => path.replace(/[\\*?[\]!# ]/g, '\\$&');

/** For git: none of these belongs into the working tree, whichever branch is checked out. */
function patternsFor(top: string, directories: readonly string[], links: readonly string[]): string {
  const under = directories.flatMap((directory) => {
    const path = relative(top, directory);
    const prefix = path === '' ? '/' : `/${literal(path)}/`;
    return [
      `${prefix}${PROJECT_FILE.join('/')}`,
      ...ROOTS.flatMap((root) => [
        ...PROGRAMS.map((name) => `${prefix}${root}/${name}`),
        ...PLUGIN_MARKS.map((mark) => `${prefix}${root}/plugins/*/${mark}`),
      ]),
    ];
  });
  const exact = links.map((link) => `/${literal(relative(top, link))}`);
  return [...under, ...exact].map((pattern) => `!${pattern}\n`).join('');
}

async function sparseOf(top: string): Promise<Sparse | null> {
  // Another working tree of a repository shares its configuration with the others.
  if ((await kindOf(join(top, '.git'))) !== 'directory') return null;
  const path = await git(top, 'rev-parse', '--path-format=absolute', '--git-path', 'info/sparse-checkout');
  const file = path.trim();
  return {
    ...{ top, file, patterns: await readFile(file, 'utf8').catch(() => null) },
    ...{ sparse: await configOf(top, SPARSE), cone: await configOf(top, CONE) },
  };
}

async function leaveOut({ top, file, patterns, sparse }: Sparse, left: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const before = sparse === 'true' && patterns !== null ? `${patterns.trimEnd()}\n` : '/*\n';
  await writeFile(file, before + left);
  await setConfig(top, CONE, 'false');
  await setConfig(top, SPARSE, 'true');
  await reapply(top);
}

async function putBack({ top, file, patterns, sparse, cone }: Sparse): Promise<void> {
  const isSparse = sparse === 'true' && patterns !== null;
  await writeFile(file, isSparse ? patterns : '/*\n');
  await setConfig(top, CONE, isSparse ? cone : 'false');
  await setConfig(top, SPARSE, 'true');
  await reapply(top);
  await setConfig(top, CONE, cone);
  await setConfig(top, SPARSE, sparse);
  if (patterns === null) await rm(file, { force: true });
  else await writeFile(file, patterns);
}

/**
 * Takes the files away that could start something, before the CLI looks. Git is told that they do not belong
 * into the working tree: then they are no change, and a branch that is checked out meanwhile brings none. What
 * git does not take away, because it was changed or is not in git, is moved. Returns what was there, from the
 * directory of the turn. Fails when something stays.
 */
export async function setAside(place: HarnessPlace): Promise<string[]> {
  const home = harnessHome(place, ANTIGRAVITY);
  await bringBack(place);
  const directories = await directoriesOf(place.workdir);
  const top = directories.at(-1) ?? place.workdir;
  const look = async () =>
    (
      await Promise.all(
        directories.map(async (directory) =>
          (await programsIn(directory)).map((path) => join(directory, path)),
        ),
      )
    ).flat();
  const before = await look();
  // Without git, or with one that cannot do it, all of them are moved.
  // What could not be undone is still to be undone, and not how it was.
  const sparse = (await readAside(home))?.git ?? (await sparseOf(top).catch(() => null));
  if (before.length === 0 && !sparse) return [];
  const aside: Aside = { servers: [], moved: [], git: sparse };
  aside.servers = (await serversOf(directories)).map((server) => ({ ...server, origin: 'repository' }));
  await writeAside(home, aside);
  if (sparse) {
    const links = await Promise.all(
      before.map(async (path) => ((await kindOf(path)) === 'link' ? [path] : [])),
    );
    await leaveOut(sparse, patternsFor(top, directories, links.flat())).catch(() => undefined);
  }
  const rest = await look();
  if (rest.length > 0) {
    const directory = join(home, 'set-aside', randomBytes(8).toString('hex'));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    aside.moved = rest.map((from, index) => ({ from, to: join(directory, String(index)) }));
    await writeAside(home, aside);
    for (const { from, to } of aside.moved) await rename(from, to);
    // Those that it has in another version are no change either, now that they are gone.
    if (sparse) await reapply(top).catch(() => undefined);
  }
  return before.map((path) => relative(place.workdir, path));
}

/** Also after a turn that had no end. Nothing that was written in the meantime is replaced. */
export async function bringBack(place: HarnessPlace): Promise<void> {
  const home = harnessHome(place, ANTIGRAVITY);
  const aside = await readAside(home);
  if (!aside) return;
  for (const { from, to } of aside.moved) {
    if ((await kindOf(to)) === undefined || (await kindOf(from)) !== undefined) continue;
    await mkdir(dirname(from), { recursive: true });
    await rename(to, from);
  }
  if (aside.git && (await kindOf(join(aside.git.top, '.git'))) === 'directory') {
    try {
      await putBack(aside.git);
    } catch {
      // For example a version that git has to fetch first, and cannot. The next turn tries again.
      await writeAside(home, { ...aside, moved: [] });
      return;
    }
  }
  await removeHomeFiles(home, [{ path: RECORD }]);
}
