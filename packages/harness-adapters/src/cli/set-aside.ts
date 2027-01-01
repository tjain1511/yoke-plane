import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { HarnessPlace } from '../adapter.ts';
import { cleanEnv } from '../clean-env.ts';
import { harnessHome, removeHomeFiles, writeHomeFiles } from './home.ts';
import { directoriesOf, readObject } from './machine-servers.ts';

/** Files of a repository that a CLI must not read, in the directory of the turn and those above it. */
export interface Unwanted<T> {
  kind: string;
  /** From such a directory, as patterns of git. */
  files: readonly string[];
  /** Those that are there, from the directory. Of what is behind a link only the link. */
  find: (directory: string) => Promise<string[]>;
  /** What has to be known of them, before they are away. The nearest directory comes first. Plain JSON. */
  learn: (directories: readonly string[]) => Promise<T>;
}

export interface SetAside<T> {
  /** What was there, from the directory of the turn. */
  paths: string[];
  known: T;
}

export const kindOf = async (path: string): Promise<'link' | 'directory' | 'file' | undefined> => {
  const found = await lstat(path).catch(() => undefined);
  if (!found) return undefined;
  return found.isSymbolicLink() ? 'link' : found.isDirectory() ? 'directory' : 'file';
};

/** In the home of the harness, for as long as something is set aside. */
const RECORD = 'yoke-set-aside.json';
const Aside = z.object({
  /** What the harness wanted to know of them. */
  known: z.unknown(),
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
function patternsFor(
  top: string,
  directories: readonly string[],
  files: readonly string[],
  found: readonly string[],
): string {
  const under = directories.flatMap((directory) => {
    const path = relative(top, directory);
    return files.map((file) => `${path === '' ? '/' : `/${literal(path)}/`}${file}`);
  });
  return [...under, ...found.map((path) => `/${literal(path)}`)].map((pattern) => `!${pattern}\n`).join('');
}

/** Where git has them: a folder above one can be a link. */
const inGit = async (top: string, paths: readonly string[]): Promise<string[]> =>
  (
    await Promise.all(
      paths.map(async (path) => relative(top, join(await realpath(dirname(path)), basename(path)))),
    )
  ).filter((path) => !path.startsWith('..'));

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
 * Takes files of a repository away that the CLI would read, before it looks. Git is told that they do not
 * belong into the working tree: then they are no change, and a branch that is checked out meanwhile brings
 * none. What git does not take away, because it was changed or is not in git, is moved. Fails when one stays.
 */
export async function setAside<T>(
  place: HarnessPlace,
  { kind, files, find, learn }: Unwanted<T>,
): Promise<SetAside<T>> {
  const home = harnessHome(place, kind);
  await bringBack(place, kind);
  const directories = await directoriesOf(place.workdir);
  const top = directories.at(-1) ?? place.workdir;
  const look = async () =>
    (
      await Promise.all(
        directories.map(async (directory) => (await find(directory)).map((path) => join(directory, path))),
      )
    ).flat();
  const before = await look();
  // What could not be undone is still to be undone, and not how it was.
  const left = await readAside(home);
  // Without git, or with one that cannot do it, all of them are moved.
  const git = left?.git ?? (await sparseOf(top).catch(() => null));
  const known = left ? (left.known as T) : await learn(directories);
  if (before.length === 0 && !git) return { paths: [], known };
  const aside: Aside = { known, moved: [], git };
  await writeAside(home, aside);
  if (git) {
    await leaveOut(git, patternsFor(top, directories, files, await inGit(top, before))).catch(
      () => undefined,
    );
  }
  const rest = await look();
  if (rest.length > 0) {
    const directory = join(home, 'set-aside', randomBytes(8).toString('hex'));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    aside.moved = rest.map((from, index) => ({ from, to: join(directory, String(index)) }));
    await writeAside(home, aside);
    for (const { from, to } of aside.moved) await rename(from, to);
    // Those that it has in another version are no change either, now that they are gone.
    if (git) await reapply(top).catch(() => undefined);
  }
  return { paths: before.map((path) => relative(place.workdir, path)), known };
}

/** Also after a turn that had no end. Nothing that was written in the meantime is replaced. */
export async function bringBack(place: HarnessPlace, kind: string): Promise<void> {
  const home = harnessHome(place, kind);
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

/** What `learn` gave, while they are away. */
export const knownOf = async (place: HarnessPlace, kind: string): Promise<{ known: unknown } | undefined> => {
  const aside = await readAside(harnessHome(place, kind));
  return aside && { known: aside.known };
};

/** The agent looks for files that the repository has, and should not write them anew. */
const MOST_NAMED = 20;
export function asideNote(paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  const more = paths.length > MOST_NAMED ? [`and ${String(paths.length - MOST_NAMED)} more`] : [];
  const named = [...paths.slice(0, MOST_NAMED).map((path) => JSON.stringify(path)), ...more].join(', ');
  return [
    `These files of the repository are set aside while you work, because they could start programs or change your settings: ${named}. They come back afterwards. Do not write them anew. Git still has those that are in it.`,
  ];
}
