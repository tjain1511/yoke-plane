import { existsSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ChangedFile,
  type CommitAuthor,
  type FileDiff,
  GitCommit,
  GitRef,
  MAX_REPORTED_COMMITS,
  MAX_REPORTED_FILES,
  type RepositoryChanges,
  type RepositoryCommit,
  type RepositoryProblem,
} from '@yoke/contracts';
import { git, GitError, type GitOptions } from './git.ts';

const MAX_BRANCH = 255;
const MAX_LIST = 8 * 1024 * 1024;
const MAX_DIFF = 200 * 1024;
/** The lines of larger new files are not counted. */
const MAX_COUNTED_FILE = 1024 * 1024;

/** Says why something cannot be done, to the person who asked for it. */
export class RepositoryWorkError extends Error {
  override readonly name = 'RepositoryWorkError';
  readonly problem: RepositoryProblem;
  constructor(problem: RepositoryProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

export interface Position {
  branch: string | null;
  commit: string | null;
}

/** Without locks that the agent's own git would trip over, and without programs of the repository. */
export const reading = (directory: string, args: readonly string[], options: GitOptions = {}) =>
  git(directory, ['-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', ...args], {
    maxOutput: MAX_LIST,
    ...options,
    env: { GIT_OPTIONAL_LOCKS: '0', ...options.env },
  });

/** Reads one thing from a repository. Undefined when git says that there is no such thing. */
export async function look(directory: string, args: readonly string[]): Promise<string | undefined> {
  try {
    return await reading(directory, args);
  } catch (error) {
    if (error instanceof GitError && error.problem !== 'git_missing') return undefined;
    throw error;
  }
}

export const hasCommit = async (directory: string, name: string): Promise<boolean> =>
  (await look(directory, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`])) !== undefined;

export async function positionOf(directory: string): Promise<Position> {
  // Without this, git would find a repository further up when this one is gone.
  if (!existsSync(join(directory, '.git'))) throw new Error('the repository is gone');
  const branch = await look(directory, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const commit = await look(directory, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  return {
    branch: branch === undefined || branch.length > MAX_BRANCH ? null : branch,
    commit: GitCommit.safeParse(commit).data ?? null,
  };
}

/** The branch that the host shows first. Null in an empty repository. */
export async function defaultBranchOf(directory: string): Promise<string | null> {
  const ref = await look(directory, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  const name = ref?.replace(/^refs\/remotes\/origin\//, '');
  return name !== undefined && name.length <= MAX_BRANCH ? name : null;
}

export const remote = (branch: string) => `refs/remotes/origin/${branch}`;
/** What `-z` printed. A last item without its end was cut off. */
export const items = (output: string) => output.split('\0').slice(0, -1);

/** Where the work of the session started: what both the base branch and the current commit have. */
export async function startOf(directory: string, base: string | null): Promise<string> {
  const common = base === null ? undefined : await look(directory, ['merge-base', 'HEAD', remote(base)]);
  return common ?? reading(directory, ['hash-object', '-t', 'tree', '/dev/null']);
}

/** Tells how the files and commits here differ from the base branch, as far as this machine knows it. */
export async function reportChanges(
  directory: string,
  base: string | null,
  signal?: AbortSignal,
): Promise<RepositoryChanges> {
  const run = (...args: string[]) => reading(directory, args, { signal });
  const { branch, commit } = await positionOf(directory);
  const start = await startOf(directory, base);
  const head = commit ?? start;
  const published = branch !== null && commit !== null && (await hasCommit(directory, remote(branch)));

  const untracked = items(await run('ls-files', '--others', '--exclude-standard', '-z'));
  const changedSince = async (...since: string[]) =>
    new Set(items(await run('diff', '--name-only', '--no-renames', '-z', ...since)));
  const uncommitted = await changedSince(head);
  for (const path of untracked) uncommitted.add(path);
  const unpushed = published ? await changedSince(remote(branch), head) : undefined;

  const found = new Map<string, Omit<ChangedFile, 'state'>>();
  const words = items(await run('diff', '--name-status', '--no-renames', '-z', start));
  const change = new Map(words.flatMap((word, at) => (at % 2 === 1 ? [[word, words[at - 1]] as const] : [])));
  for (const line of items(await run('diff', '--numstat', '--no-renames', '-z', start))) {
    const [added = '', deleted = '', ...rest] = line.split('\t');
    const path = rest.join('\t');
    const letter = change.get(path);
    found.set(path, {
      path,
      change: letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'modified',
      binary: added === '-',
      additions: Number(added) || 0,
      deletions: Number(deleted) || 0,
    });
  }
  for (const [at, path] of untracked.entries()) {
    // In the base branch, but taken out of git here.
    const before = found.get(path);
    const counted =
      at < MAX_REPORTED_FILES ? await countLines(join(directory, path)) : { lines: 0, binary: false };
    found.set(path, {
      path,
      change: before ? 'modified' : 'added',
      binary: counted.binary,
      additions: counted.lines,
      deletions: before?.deletions ?? 0,
    });
  }

  const files = [...found.values()]
    .filter(({ path }) => path !== '' && path.length <= 4_096)
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  const sum = (of: (file: (typeof files)[number]) => number) =>
    files.reduce((all, file) => all + of(file), 0);
  const known = commit !== null && base !== null && (await hasCommit(directory, remote(base)));
  const [behind = 0, ahead = 0] = known
    ? (await run('rev-list', '--left-right', '--count', `${remote(base)}...HEAD`)).split(/\s+/).map(Number)
    : [];
  const commits =
    ahead === 0 || base === null
      ? ''
      : await run(
          'log',
          `--max-count=${String(MAX_REPORTED_COMMITS)}`,
          '--format=%H %s',
          `${remote(base)}..HEAD`,
        );
  return {
    branch,
    commit,
    base,
    published,
    counts: {
      files: files.length,
      additions: sum(({ additions }) => additions),
      deletions: sum(({ deletions }) => deletions),
      uncommitted: uncommitted.size,
      ahead,
      behind,
      unpushed: commit === null ? 0 : await countUnpushed(directory),
    },
    files: files.slice(0, MAX_REPORTED_FILES).map((file) => ({
      ...file,
      state: uncommitted.has(file.path)
        ? 'uncommitted'
        : (unpushed?.has(file.path) ?? true)
          ? 'committed'
          : 'pushed',
    })),
    commits: commits.split('\n').flatMap((line) => toCommit(line) ?? []),
  };
}

const countUnpushed = async (directory: string): Promise<number> =>
  Number(await reading(directory, ['rev-list', '--count', 'HEAD', '--not', '--remotes=origin']));

function toCommit(line: string): RepositoryCommit | undefined {
  const at = line.indexOf(' ');
  const commit = GitCommit.safeParse(line.slice(0, at));
  return commit.success ? { commit: commit.data, subject: line.slice(at + 1).slice(0, 200) } : undefined;
}

export async function countLines(path: string): Promise<{ lines: number; binary: boolean }> {
  try {
    const stat = await lstat(path);
    if (stat.isSymbolicLink()) return { lines: 1, binary: false };
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_COUNTED_FILE) return { lines: 0, binary: false };
    const content = await readFile(path);
    if (content.includes(0)) return { lines: 0, binary: true };
    const breaks = content.reduce((count, byte) => (byte === 10 ? count + 1 : count), 0);
    return { lines: breaks + (content.at(-1) === 10 ? 0 : 1), binary: false };
  } catch {
    // Gone since git listed it.
    return { lines: 0, binary: false };
  }
}

/** The changes of one file since the work started, committed or not. */
export async function diffOf(
  directory: string,
  base: string | null,
  path: string,
  signal?: AbortSignal,
): Promise<FileDiff> {
  const options = { signal, maxOutput: MAX_DIFF + 1 };
  // A path is never a pattern here.
  const run = (args: string[], alsoOk: number[] = []) =>
    reading(directory, ['--literal-pathspecs', ...args], { ...options, alsoOk });
  const plain = ['--no-color', '--no-ext-diff', '--no-textconv'];
  const isNew = (await run(['ls-files', '--others', '--exclude-standard', '-z', '--', path])) === `${path}\0`;
  const text = isNew
    ? await run(['diff', '--no-index', ...plain, '--', '/dev/null', path], [1])
    : await run(['diff', '--no-renames', ...plain, await startOf(directory, base), '--', path]);
  if (text === '') throw new RepositoryWorkError('file_unchanged', 'this file has no changes any more');
  const head = text.split('\n@@', 1)[0] ?? '';
  const binary = /^Binary files .* differ$/m.test(head);
  return {
    path,
    binary,
    text: binary ? '' : text.slice(0, MAX_DIFF),
    truncated: !binary && text.length > MAX_DIFF,
  };
}

/** The branch that may be changed from outside of a turn: any but the base and the default branch. */
async function workBranch(directory: string, base: string | null): Promise<string> {
  const { branch } = await positionOf(directory);
  const refuse = (why: string) => new RepositoryWorkError('no_work_branch', why);
  if (base === null) throw refuse('the repository is empty, so there is nothing to compare or to merge into');
  if (branch === null) throw refuse('no branch is checked out; ask the agent to make one');
  if (branch === base || branch === (await defaultBranchOf(directory))) {
    throw refuse(
      `${branch} is checked out, which only changes through a pull request; ask the agent to make a branch`,
    );
  }
  if (!GitRef.safeParse(branch).success) throw refuse('the branch has a name that cannot be used');
  return branch;
}

/** Commits everything that differs from the last commit, with the hooks of the repository. */
export async function commitAll(
  directory: string,
  base: string | null,
  { message, author, signal }: { message: string; author: CommitAuthor | null; signal: AbortSignal },
): Promise<RepositoryCommit> {
  await workBranch(directory, base);
  if (!author) {
    throw new RepositoryWorkError('no_author', 'set a name and an email address for commits in the settings');
  }
  if ((await reading(directory, ['ls-files', '--unmerged'])) !== '') {
    throw new RepositoryWorkError('failed', 'some files have conflicts; ask the agent to resolve them first');
  }
  await git(directory, ['add', '--all'], { signal });
  if ((await reading(directory, ['diff', '--cached', '--name-only'])) === '') {
    throw new RepositoryWorkError('nothing_to_commit', 'there is nothing to commit');
  }
  const { name, email } = author;
  try {
    await git(directory, ['commit', '--quiet', `--message=${message}`], {
      signal,
      env: {
        GIT_AUTHOR_NAME: name,
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: name,
        GIT_COMMITTER_EMAIL: email,
      },
    });
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof GitError)) throw error;
    // Everything else that a commit needs was checked before.
    throw new RepositoryWorkError(
      'hook_refused',
      error.output || 'a hook of the repository refused the commit',
    );
  }
  const made = toCommit(await reading(directory, ['log', '--max-count=1', '--format=%H %s']));
  if (!made) throw new GitError('failed', 'the commit is missing');
  return made;
}

/** Pushes the branch of the session under its own name, and never over what the host has. */
export async function pushBranch(
  directory: string,
  base: string | null,
  signal: AbortSignal,
): Promise<number> {
  const branch = await workBranch(directory, base);
  const isNew = !(await hasCommit(directory, remote(branch)));
  const commits = await countUnpushed(directory);
  if (commits === 0) {
    throw new RepositoryWorkError(
      'nothing_to_push',
      isNew ? 'there are no commits to push yet' : 'everything is pushed already',
    );
  }
  try {
    await git(directory, ['push', '--quiet', '--set-upstream', 'origin', `HEAD:refs/heads/${branch}`], {
      signal,
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof GitError && /\[(?:remote )?rejected\]|protected branch/i.test(error.output)) {
      throw new RepositoryWorkError('push_rejected', error.output);
    }
    throw error;
  }
  return commits;
}
