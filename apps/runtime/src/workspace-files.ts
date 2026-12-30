import { constants, existsSync } from 'node:fs';
import { lstat, open, readdir, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import {
  type DirectoryEntry,
  type GitMark,
  MAX_DIRECTORY_PAGE,
  MAX_SEARCH_RESULTS,
  type WorkspaceAnswerOf,
  type WorkspaceProblem,
} from '@yoke/contracts';
import { FILE_HEAD_BYTES, fileTypeOf } from '@yoke/domain';
import { GitError } from './git.ts';
import type { Redactor } from './redactor.ts';
import { items, reading } from './repository-work.ts';

/** Says why a question has no answer, to the person who asked it. */
export class WorkspaceError extends Error {
  override readonly name = 'WorkspaceError';
  readonly problem: WorkspaceProblem;
  constructor(problem: WorkspaceProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

/** The runtime's own state, with the logins of harnesses, and what git keeps for itself. */
const PRIVATE_DIRECTORY = '.yoke';
const GIT_DIRECTORY = '.git';
/** Entries that a search looks at outside of what git lists. */
const MAX_WALKED = 50_000;
const MAX_STATUS = 8 * 1024 * 1024;
const MAX_LISTED_PATHS = 32 * 1024 * 1024;
/** An old version of a file is read as a whole for each part of it. */
const MAX_OLD_VERSION = 16 * 1024 * 1024;
/** Opening some folders in a row asks git once. */
const STATUS_FRESH_MS = 2_000;

const within = (root: string, path: string): boolean => path === root || path.startsWith(`${root}${sep}`);
export const isPrivate = (path: string): boolean => {
  const parts = path.split(sep);
  return parts[0] === PRIVATE_DIRECTORY || parts.includes(GIT_DIRECTORY);
};
export const outside = () =>
  new WorkspaceError('not_allowed', 'this is outside of the workspace, or kept by the platform or git');

export interface Place {
  /** From the workspace on. */
  path: string;
  /** Without links in it. */
  real: string;
}

interface RepositoryStatus {
  /** By path from the repository on. */
  marks: Map<string, GitMark>;
  /** Files and whole directories. */
  ignored: Set<string>;
}

/** The files of a session as far as people may see them. It only reads. */
export class WorkspaceFiles {
  readonly #workdir: string;
  readonly #redactor: Redactor;
  readonly #statuses = new Map<string, { at: number; status: Promise<RepositoryStatus> }>();

  constructor(workdir: string, redactor: Redactor) {
    this.#workdir = workdir;
    this.#redactor = redactor;
  }

  /** The workspace itself, without links in it. */
  root(): Promise<string> {
    return realpath(this.#workdir);
  }

  /**
   * Where a path leads. It is refused when that, or the path itself, is outside of the workspace or
   * private. An agent can make any link, so a link never counts by its own place alone.
   */
  async find(path: string): Promise<Place> {
    const root = await this.root();
    const wanted = isAbsolute(path) ? path : join(root, path);
    // Its own name, also when nothing is there. One that starts outside may still lead inside.
    const own = relative(root, wanted);
    if (isPrivate(own)) throw outside();
    let real: string;
    try {
      real = await realpath(wanted);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        throw new WorkspaceError('not_found', 'there is no such file any more');
      }
      if (code === 'ELOOP' || code === 'EACCES' || code === 'ENAMETOOLONG') throw outside();
      throw error;
    }
    if (!within(root, real) || isPrivate(relative(root, real))) throw outside();
    return { path: own.startsWith('..') ? relative(root, real) : own, real };
  }

  /** The repository around a path, which itself may be gone. Undefined: there is none. */
  async repositoryAround(path: string): Promise<Place | undefined> {
    for (let at = path; ; at = at === '' || dirname(at) === '.' ? '' : dirname(at)) {
      const place = await this.find(at).catch((error: unknown) => {
        if (error instanceof WorkspaceError && error.problem === 'not_found') return undefined;
        throw error;
      });
      if (place && existsSync(join(place.real, GIT_DIRECTORY))) return place;
      if (at === '') return undefined;
    }
  }

  async list(
    { path, ignored, offset }: { path: string; ignored: boolean; offset: number },
    signal: AbortSignal,
  ): Promise<WorkspaceAnswerOf<'list'>> {
    const place = await this.find(path);
    if (!(await stat(place.real)).isDirectory()) throw new WorkspaceError('wrong_kind', 'this is a file');
    const repository = await this.repositoryAround(place.path);
    const status = repository && (await this.status(repository.real, signal));
    const inside = repository ? relative(repository.real, place.real) : '';
    const root = await this.root();
    const shown = (await readdir(place.real, { withFileTypes: true }))
      .filter(({ name }) => !isPrivate(relative(root, join(place.real, name))))
      .map((entry) => {
        const own = join(inside, entry.name);
        return { entry, own, isIgnored: status !== undefined && isIgnored(status, own) };
      })
      .filter(({ isIgnored }) => ignored || !isIgnored)
      // Folders come first. A link to one is among the files, because finding out costs a look at each.
      .sort(
        (a, b) =>
          Number(b.entry.isDirectory()) - Number(a.entry.isDirectory()) ||
          a.entry.name.localeCompare(b.entry.name, 'en', { numeric: true }),
      );
    const page = shown.slice(offset, offset + MAX_DIRECTORY_PAGE);
    const entries = await Promise.all(
      page.map(async ({ entry: { name }, own, isIgnored }): Promise<DirectoryEntry> => {
        const about = await this.#describe(join(place.real, name), root);
        const mark = status && !isIgnored ? (status.marks.get(own) ?? null) : null;
        return { name, ...about, mark, ignored: isIgnored };
      }),
    );
    const end = offset + page.length;
    return {
      kind: 'list',
      path: place.path,
      entries,
      nextOffset: end < shown.length ? end : null,
      total: shown.length,
    };
  }

  async #describe(
    path: string,
    root: string,
  ): Promise<Pick<DirectoryEntry, 'kind' | 'bytes' | 'modifiedAt' | 'repository'>> {
    const plain = { bytes: null, modifiedAt: null, repository: false };
    try {
      let about = await lstat(path);
      if (about.isSymbolicLink()) {
        const real = await realpath(path).catch(() => undefined);
        if (real === undefined || !within(root, real) || isPrivate(relative(root, real))) {
          return { kind: 'link', ...plain };
        }
        about = await stat(real);
      }
      const modifiedAt = new Date(about.mtimeMs).toISOString();
      if (about.isFile()) return { kind: 'file', bytes: about.size, modifiedAt, repository: false };
      if (!about.isDirectory()) return { kind: 'other', ...plain };
      return {
        kind: 'directory',
        bytes: null,
        modifiedAt,
        repository: existsSync(join(path, GIT_DIRECTORY)),
      };
    } catch {
      // Gone since it was listed.
      return { kind: 'other', ...plain };
    }
  }

  /** What git says about the files of a repository. */
  status(repository: string, signal: AbortSignal): Promise<RepositoryStatus> {
    const known = this.#statuses.get(repository);
    if (known && performance.now() - known.at < STATUS_FRESH_MS) return known.status;
    const status = readStatus(repository, signal);
    this.#statuses.set(repository, { at: performance.now(), status });
    status.catch(() => this.#statuses.delete(repository));
    return status;
  }

  /** A turn can have changed anything. */
  forget(): void {
    this.#statuses.clear();
  }

  async search(
    { text, ignored }: { text: string; ignored: boolean },
    signal: AbortSignal,
  ): Promise<WorkspaceAnswerOf<'search'>> {
    const wanted = text.toLowerCase();
    const root = await this.root();
    const found: string[] = [];
    let cut = false;
    let walked = 0;
    const take = (path: string) => {
      if (path.toLowerCase().includes(wanted) && !isPrivate(path)) found.push(path);
    };
    const directories = [''];
    for (let path = directories.pop(); path !== undefined; path = directories.pop()) {
      signal.throwIfAborted();
      const real = join(root, path);
      if (!ignored && existsSync(join(real, GIT_DIRECTORY))) {
        const args = ['ls-files', '--cached', '--others', '--exclude-standard', '--deduplicate', '-z'];
        const output = await reading(real, args, { signal, maxOutput: MAX_LISTED_PATHS });
        cut ||= output.length >= MAX_LISTED_PATHS;
        for (const file of items(output)) take(join(path, file));
        continue;
      }
      const entries = await readdir(real, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const own = join(path, entry.name);
        if (isPrivate(own)) continue;
        if (++walked > MAX_WALKED) {
          cut = true;
          break;
        }
        if (entry.isDirectory()) directories.push(own);
        else take(own);
      }
      if (cut) break;
    }
    const rank = (path: string) => {
      const name = basename(path).toLowerCase();
      return name.startsWith(wanted) ? 0 : name.includes(wanted) ? 1 : 2;
    };
    const best = found
      .map((path) => ({ path, rank: rank(path) }))
      .sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
    const paths: string[] = [];
    for (const { path } of best) {
      if (paths.length === MAX_SEARCH_RESULTS) break;
      // Git also lists what was deleted without telling it.
      if (await lstat(join(root, path)).catch(() => undefined)) paths.push(path);
    }
    return { kind: 'search', paths, truncated: cut || best.length > MAX_SEARCH_RESULTS };
  }

  /** A part of a file, with the known secrets of the session masked. */
  async read(
    asked: { path: string; offset: number; length: number; commit: string | null },
    signal: AbortSignal,
  ): Promise<WorkspaceAnswerOf<'file'>> {
    if (asked.commit !== null) return this.#readOld({ ...asked, commit: asked.commit }, signal);
    const { path, offset, length } = asked;
    const place = await this.find(path);
    const file = await this.#open(place);
    try {
      const about = await file.stat();
      // What stands across the edge of a part is only found with some of the parts around it.
      const around = this.#redactor.longest;
      const from = Math.max(0, offset - around);
      const wide = await readFully(file, from, length + around + (offset - from));
      this.#redactor.bytes(wide);
      const head = offset === 0 ? wide : await readFully(file, 0, FILE_HEAD_BYTES);
      const repository = await this.repositoryAround(place.path);
      return {
        kind: 'file',
        path: place.path,
        bytes: about.size,
        modifiedAt: new Date(about.mtimeMs).toISOString(),
        ...fileTypeOf(place.path, head.subarray(0, FILE_HEAD_BYTES)),
        offset,
        data: wide.subarray(offset - from, offset - from + length).toString('base64'),
        repository: repository
          ? { path: repository.path, file: relative(repository.real, place.real) }
          : null,
      };
    } finally {
      await file.close();
    }
  }

  /** All of a file, masked, for a copy of it. */
  async readWhole(place: Place, limit: number): Promise<Buffer> {
    const file = await this.#open(place);
    try {
      const { size } = await file.stat();
      if (size > limit)
        throw new WorkspaceError('too_large', `the file has more than ${String(limit)} bytes`);
      const content = await readFully(file, 0, size);
      this.#redactor.bytes(content);
      return content;
    } finally {
      await file.close();
    }
  }

  async #open(place: Place) {
    // Does not follow a link that was put there since, and does not wait for the other end of a pipe.
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const file = await open(place.real, flags).catch((error: unknown) => {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOENT') throw new WorkspaceError('not_found', 'there is no such file any more');
      if (code === 'ELOOP') throw outside();
      if (code === 'EACCES') throw new WorkspaceError('not_allowed', 'the machine may not read this file');
      if (code === 'ENXIO') throw new WorkspaceError('wrong_kind', 'this is not a file');
      throw error;
    });
    try {
      if (!(await file.stat()).isFile()) throw new WorkspaceError('wrong_kind', 'this is not a file');
      // A folder on the way may have become a link after it was checked. Linux says what is open.
      const opened = await readlink(`/proc/self/fd/${String(file.fd)}`).catch(() => place.real);
      const root = await this.root();
      if (!within(root, opened) || isPrivate(relative(root, opened))) throw outside();
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async #readOld(
    { path, offset, length, commit }: { path: string; offset: number; length: number; commit: string },
    signal: AbortSignal,
  ): Promise<WorkspaceAnswerOf<'file'>> {
    if (isPrivate(path)) throw outside();
    const repository = await this.repositoryAround(path);
    if (!repository) throw new WorkspaceError('no_repository', 'there is no repository here');
    const file = relative(repository.path, path);
    const name = `${commit}:${file}`;
    const lookUp = (args: string[], raw: boolean, maxOutput: number) =>
      reading(repository.real, args, { signal, raw, maxOutput }).catch((error: unknown) => {
        if (error instanceof GitError && error.problem === 'failed') {
          throw new WorkspaceError('not_found', 'this commit does not have the file');
        }
        throw error;
      });
    const bytes = Number(await lookUp(['cat-file', '-s', name], false, 100));
    if (bytes > MAX_OLD_VERSION) throw new WorkspaceError('too_large', 'this version is too large to show');
    const content = Buffer.from(await lookUp(['cat-file', 'blob', name], true, bytes), 'latin1');
    this.#redactor.bytes(content);
    return {
      kind: 'file',
      path,
      bytes,
      modifiedAt: null,
      ...fileTypeOf(path, content.subarray(0, FILE_HEAD_BYTES)),
      offset,
      data: content.subarray(offset, offset + length).toString('base64'),
      repository: { path: repository.path, file },
    };
  }
}

async function readFully(
  file: Awaited<ReturnType<typeof open>>,
  from: number,
  length: number,
): Promise<Buffer> {
  const { size } = await file.stat();
  const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - from)));
  let done = 0;
  while (done < buffer.length) {
    const { bytesRead } = await file.read(buffer, done, buffer.length - done, from + done);
    if (bytesRead === 0) break;
    done += bytesRead;
  }
  return buffer.subarray(0, done);
}

function isIgnored({ ignored }: RepositoryStatus, path: string): boolean {
  for (let at = path; at !== '.' && at !== ''; at = dirname(at)) if (ignored.has(at)) return true;
  return false;
}

/** From the strongest on: what a folder shows when several things changed in it. */
const STRENGTH: readonly GitMark[] = ['conflicted', 'modified', 'deleted', 'renamed', 'added', 'untracked'];

async function readStatus(repository: string, signal: AbortSignal): Promise<RepositoryStatus> {
  const args = [
    'status',
    '--porcelain=v1',
    '-z',
    '--no-renames',
    '--untracked-files=all',
    '--ignored=matching',
  ];
  const marks = new Map<string, GitMark>();
  const ignored = new Set<string>();
  for (const item of items(await reading(repository, args, { signal, maxOutput: MAX_STATUS }))) {
    const code = item.slice(0, 2);
    const path = item.slice(3).replace(/\/$/, '');
    if (code === '!!') {
      ignored.add(path);
      continue;
    }
    const mark = markOf(code);
    marks.set(path, mark);
    for (let at = dirname(path); at !== '.'; at = dirname(at)) {
      const before = marks.get(at);
      // Everything above has at least this one already.
      if (before && STRENGTH.indexOf(before) <= STRENGTH.indexOf(mark)) break;
      marks.set(at, mark);
    }
  }
  return { marks, ignored };
}

function markOf(code: string): GitMark {
  if (code === '??') return 'untracked';
  if (code.includes('U') || code === 'AA' || code === 'DD') return 'conflicted';
  if (code.includes('D')) return 'deleted';
  if (code.startsWith('A')) return 'added';
  return 'modified';
}
