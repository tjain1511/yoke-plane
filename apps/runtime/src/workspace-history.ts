import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  type ComparedFile,
  type ComparedRange,
  GitCommit,
  MAX_BRANCHES,
  MAX_COMPARED_FILES,
  MAX_FILE_DIFF,
  MAX_REMOTE_BRANCHES,
  MAX_REPOSITORIES,
  MAX_UNPUSHED,
  type WorkspaceAnswerOf,
  type WorkspaceBranch,
  type WorkspaceCommit,
  type WorkspaceOverview,
  type WorkspaceRepository,
} from '@yoke/contracts';
import {
  countLines,
  defaultBranchOf,
  hasCommit,
  items,
  look,
  positionOf,
  reading,
  remote,
  startOf,
} from './repository-work.ts';
import { isPrivate, outside, type Place, type WorkspaceFiles, WorkspaceError } from './workspace-files.ts';

/** Not looked into for repositories: they are large, and what they hold is not the work. */
const SKIPPED = new Set(['node_modules', 'vendor', 'target', 'dist', 'build']);
const MAX_NAME = 255;
const MAX_TEXT = 200;
const MAX_MESSAGE = 20_000;
/** The lines of more new files are not counted. */
const MAX_COUNTED = 200;
const PLAIN = ['--no-color', '--no-ext-diff', '--no-textconv'];
const COMMIT_FORMAT = '--format=%H%x00%aI%x00%an%x00%s%x00';

export interface HistoryOptions {
  files: WorkspaceFiles;
  /** The branch that a repository was cloned from. Undefined: this is not known. */
  baseOf: (directory: string) => string | null | undefined;
}

/** Repositories of the workspace with their history. It only reads. */
export class WorkspaceHistory {
  readonly #files: WorkspaceFiles;
  readonly #baseOf: HistoryOptions['baseOf'];

  constructor({ files, baseOf }: HistoryOptions) {
    this.#files = files;
    this.#baseOf = baseOf;
  }

  async overview(signal: AbortSignal): Promise<WorkspaceOverview> {
    const directory = await this.#files.root();
    const repositories: WorkspaceRepository[] = [];
    for (const path of await this.#repositories(directory)) {
      repositories.push(await this.#describe(path, join(directory, path), signal));
    }
    return { directory, repositories };
  }

  /** The workspace itself, and what is up to two levels below. Links are not followed. */
  async #repositories(root: string): Promise<string[]> {
    const found: string[] = [];
    const visit = async (path: string, depth: number): Promise<void> => {
      if (found.length === MAX_REPOSITORIES) return;
      if (existsSync(join(root, path, '.git'))) {
        found.push(path);
        if (path !== '') return;
      }
      if (depth === 0) return;
      const entries = await readdir(join(root, path), { withFileTypes: true }).catch(() => []);
      for (const { name } of entries.filter((entry) => entry.isDirectory()).sort(byName)) {
        if (!name.startsWith('.') && !SKIPPED.has(name)) await visit(join(path, name), depth - 1);
      }
    };
    await visit('', 2);
    return found.slice(0, MAX_REPOSITORIES);
  }

  async #describe(path: string, real: string, signal: AbortSignal): Promise<WorkspaceRepository> {
    const { branch, commit } = await positionOf(real);
    const base = await this.#base(real);
    const { marks } = await this.#files.status(real, signal);
    const uncommitted = [...marks.keys()].filter(
      (file) => !hasInside(marks, file) && !isPrivate(join(path, file)),
    );
    return {
      path,
      name: path === '' ? basename(real) : basename(path),
      branch,
      commit,
      base,
      uncommitted: uncommitted.length,
      ...(await branchesOf(real, base, signal)),
      unpushed:
        commit === null
          ? []
          : await commitsOf(
              real,
              ['--branches', 'HEAD', '--not', '--remotes=origin'],
              0,
              MAX_UNPUSHED,
              signal,
            ),
    };
  }

  async #base(real: string): Promise<string | null> {
    const base = this.#baseOf(real) ?? (await defaultBranchOf(real));
    return base !== null && (await hasCommit(real, remote(base))) ? base : null;
  }

  async log(
    asked: {
      repository: string;
      revision: string | null;
      path: string | null;
      offset: number;
      limit: number;
    },
    signal: AbortSignal,
  ): Promise<WorkspaceAnswerOf<'log'>> {
    const { real } = await this.#repository(asked.repository, asked.path);
    const start = await resolveRevision(real, asked.revision);
    // Nothing was committed yet.
    if (start === undefined) return { kind: 'log', commits: [], nextOffset: null };
    const what = asked.path === null ? [start] : ['--follow', start, '--', asked.path];
    const found = await commitsOf(real, what, asked.offset, asked.limit + 1, signal);
    const commits = found.slice(0, asked.limit);
    const nextOffset = found.length > commits.length ? asked.offset + commits.length : null;
    return { kind: 'log', commits, nextOffset };
  }

  async commit(
    asked: { repository: string; commit: string },
    signal: AbortSignal,
  ): Promise<WorkspaceAnswerOf<'commit'>> {
    const place = await this.#repository(asked.repository);
    await mustHave(place.real, asked.commit);
    const [commit] = await commitsOf(place.real, [asked.commit], 0, 1, signal);
    if (!commit) throw noCommit();
    const show = (format: string) =>
      reading(place.real, ['log', '--max-count=1', `--format=${format}`, asked.commit], { signal });
    const parents = (await show('%P')).split(' ').filter(Boolean);
    const message = (await show('%B')).trim().slice(0, MAX_MESSAGE);
    const compared = await this.#compare(place, { kind: 'commit', commit: asked.commit }, signal);
    return { kind: 'commit', commit: { ...commit, message, parents }, ...compared };
  }

  async compare(
    asked: { repository: string; range: ComparedRange },
    signal: AbortSignal,
  ): Promise<WorkspaceAnswerOf<'compare'>> {
    const place = await this.#repository(asked.repository);
    return { kind: 'compare', ...(await this.#compare(place, asked.range, signal)) };
  }

  async #compare(
    { path, real }: Place,
    range: ComparedRange,
    signal: AbortSignal,
  ): Promise<{ files: ComparedFile[]; total: number }> {
    const between = await this.#between(real, range);
    const run = (...args: string[]) => reading(real, args, { signal });
    const files = parseCompared(
      items(await run('diff', '--name-status', '--find-renames', ...PLAIN, '-z', ...between)),
      items(await run('diff', '--numstat', '--find-renames', ...PLAIN, '-z', ...between)),
    );
    if (between.length === 1) {
      const untracked = items(await run('ls-files', '--others', '--exclude-standard', '-z'));
      for (const [at, file] of untracked.entries()) {
        const { lines, binary } =
          at < MAX_COUNTED ? await countLines(join(real, file)) : { lines: 0, binary: false };
        // In the earlier state, but taken out of git since.
        const before = files.get(file);
        files.set(file, {
          ...{ path: file, previousPath: null, change: before ? 'modified' : 'added', binary },
          ...{ additions: lines, deletions: before?.deletions ?? 0 },
        });
      }
    }
    const all = [...files.values()]
      .filter((file) => file.path !== '' && !isPrivate(join(path, file.path)))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
    return { files: all.slice(0, MAX_COMPARED_FILES), total: all.length };
  }

  async diff(
    asked: { repository: string; range: ComparedRange; path: string; previousPath: string | null },
    signal: AbortSignal,
  ): Promise<WorkspaceAnswerOf<'diff'>> {
    const { path, previousPath } = asked;
    const { real } = await this.#repository(asked.repository, path, previousPath);
    const between = await this.#between(real, asked.range);
    // A path is never a pattern here.
    const run = (args: string[], alsoOk: number[] = []) =>
      reading(real, ['--literal-pathspecs', ...args], { signal, maxOutput: MAX_FILE_DIFF + 4_096, alsoOk });
    const isNew =
      between.length === 1 &&
      (await run(['ls-files', '--others', '--exclude-standard', '-z', '--', path])) === `${path}\0`;
    const paths = previousPath === null ? [path] : [previousPath, path];
    const text = isNew
      ? await run(['diff', '--no-index', ...PLAIN, '--', '/dev/null', path], [1])
      : await run(['diff', '--find-renames', ...PLAIN, ...between, '--', ...paths]);
    if (text === '') throw new WorkspaceError('not_found', 'this file has no changes any more');
    const start = text.startsWith('@@') ? 0 : text.indexOf('\n@@') + 1;
    const head = start > 0 ? text.slice(0, start) : text;
    if (/^Binary files .* differ$/m.test(head)) {
      return { kind: 'diff', path, binary: true, text: '', truncated: false };
    }
    // Only its name or its mode changed.
    const changes = start > 0 ? text.slice(start) : '';
    const truncated = changes.length > MAX_FILE_DIFF;
    // Whole lines only.
    const shown = truncated ? changes.slice(0, changes.lastIndexOf('\n', MAX_FILE_DIFF)) : changes;
    return { kind: 'diff', path, binary: false, text: shown, truncated };
  }

  /** What `git diff` compares. One: with the files as they are. */
  async #between(real: string, range: ComparedRange): Promise<[string] | [string, string]> {
    const empty = () => reading(real, ['hash-object', '-t', 'tree', '/dev/null']);
    const { commit: head } = await positionOf(real);
    switch (range.kind) {
      case 'base_to_files':
        return [await startOf(real, await this.#base(real))];
      case 'base_to_head':
        return [await startOf(real, await this.#base(real)), head ?? (await empty())];
      case 'head_to_files':
        return [head ?? (await empty())];
      case 'commit': {
        await mustHave(real, range.commit);
        const parent = await look(real, ['rev-parse', '--verify', '--quiet', `${range.commit}^1`]);
        return [parent ?? (await empty()), range.commit];
      }
    }
  }

  async #repository(path: string, ...files: (string | null)[]): Promise<Place> {
    const place = await this.#files.find(path);
    if (!existsSync(join(place.real, '.git'))) {
      throw new WorkspaceError('no_repository', 'there is no repository here any more');
    }
    if (files.some((file) => file !== null && isPrivate(join(place.path, file)))) throw outside();
    return place;
  }
}

const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);

/** Folders carry the marks of what is in them. */
function hasInside(marks: ReadonlyMap<string, unknown>, path: string): boolean {
  for (const other of marks.keys()) if (other.startsWith(`${path}/`)) return true;
  return false;
}

const noCommit = () => new WorkspaceError('no_commit', 'the repository on the machine has no such commit');
async function mustHave(real: string, commit: string): Promise<void> {
  if (!(await hasCommit(real, commit))) throw noCommit();
}

/** Undefined: nothing was committed yet. */
async function resolveRevision(real: string, revision: string | null): Promise<string | undefined> {
  if (revision === null) return (await positionOf(real)).commit ?? undefined;
  const names = [`refs/heads/${revision}`, remote(revision)];
  if (GitCommit.safeParse(revision).success) names.push(revision);
  for (const name of names) {
    const commit = await look(real, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]);
    if (commit !== undefined) return commit;
  }
  throw noCommit();
}

async function commitsOf(
  real: string,
  what: readonly string[],
  skip: number,
  count: number,
  signal: AbortSignal,
): Promise<WorkspaceCommit[]> {
  const limits = [`--max-count=${String(count)}`, `--skip=${String(skip)}`];
  const output = await reading(real, ['--literal-pathspecs', 'log', ...limits, COMMIT_FORMAT, ...what], {
    signal,
  });
  const words = items(output);
  const commits: WorkspaceCommit[] = [];
  for (let at = 0; at + 3 < words.length; at += 4) {
    const [commit = '', date = '', author = '', subject = ''] = words.slice(at, at + 4);
    commits.push({
      commit: commit.trim(),
      subject: subject.slice(0, MAX_TEXT),
      author: author.slice(0, MAX_TEXT),
      at: toTime(date),
    });
  }
  return commits;
}

/** An author can claim any date. */
function toTime(date: string): string {
  const time = new Date(date);
  return Number.isNaN(time.getTime()) ? new Date(0).toISOString() : time.toISOString();
}

async function branchesOf(
  real: string,
  base: string | null,
  signal: AbortSignal,
): Promise<{ branches: WorkspaceBranch[]; remoteBranches: string[] }> {
  const run = (...args: string[]) => reading(real, args, { signal });
  const sorted = ['for-each-ref', '--sort=-committerdate'];
  const format = '--format=%(refname:lstrip=2)%00%(objectname)%00%(committerdate:iso-strict)%00%(subject)%00';
  const words = items(await run(...sorted, `--count=${String(MAX_BRANCHES)}`, format, 'refs/heads'));
  const known = (await run(...sorted, '--format=%(refname:lstrip=3)', 'refs/remotes/origin'))
    .split('\n')
    .filter((name) => name !== '' && name !== 'HEAD' && name.length <= MAX_NAME);
  const remotes = new Set(known);
  const branches: WorkspaceBranch[] = [];
  for (let at = 0; at + 3 < words.length; at += 4) {
    const [name = '', commit = '', date = '', subject = ''] = words
      .slice(at, at + 4)
      .map((word) => word.trim());
    if (name.length > MAX_NAME) continue;
    const ref = `refs/heads/${name}`;
    const [behind = null, ahead = null] =
      base === null
        ? []
        : (await run('rev-list', '--left-right', '--count', `${remote(base)}...${ref}`))
            .split(/\s+/)
            .map(Number);
    branches.push({
      ...{ name, commit, subject: subject.slice(0, MAX_TEXT), at: toTime(date) },
      ...{ published: remotes.has(name), ahead, behind },
      unpushed: Number(await run('rev-list', '--count', ref, '--not', '--remotes=origin')),
    });
  }
  const local = new Set(branches.map(({ name }) => name));
  return {
    branches,
    remoteBranches: known.filter((name) => !local.has(name)).slice(0, MAX_REMOTE_BRANCHES),
  };
}

/** Brings together what `--name-status` and `--numstat` say, each printed with `-z`. */
function parseCompared(status: readonly string[], numbers: readonly string[]): Map<string, ComparedFile> {
  const files = new Map<string, ComparedFile>();
  for (let at = 0; at < status.length;) {
    const letter = status[at++]?.charAt(0);
    const moved = letter === 'R' || letter === 'C';
    const previousPath = moved ? (status[at++] ?? null) : null;
    const path = status[at++] ?? '';
    const change =
      letter === 'R'
        ? 'renamed'
        : letter === 'A' || letter === 'C'
          ? 'added'
          : letter === 'D'
            ? 'deleted'
            : 'modified';
    files.set(path, { path, previousPath, change, binary: false, additions: 0, deletions: 0 });
  }
  for (let at = 0; at < numbers.length;) {
    const [added = '', deleted = '', ...rest] = (numbers[at++] ?? '').split('\t');
    let path = rest.join('\t');
    if (path === '') {
      // The two names of a moved file follow by themselves.
      path = numbers[at + 1] ?? '';
      at += 2;
    }
    const file = files.get(path);
    if (!file) continue;
    file.binary = added === '-';
    file.additions = Number(added) || 0;
    file.deletions = Number(deleted) || 0;
  }
  return files;
}
