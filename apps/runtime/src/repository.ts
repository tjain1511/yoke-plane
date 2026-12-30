import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type CommitAuthor,
  type GitCloneProblem,
  GitCommit,
  type RepositoryAction,
  type RepositoryChanges,
  type RepositoryEvent,
  type RepositoryOutcome,
  type TurnRepository,
} from '@yoke/contracts';
import type { Logger } from 'pino';
import { z } from 'zod';
import { git, GitError } from './git.ts';
import { type GitAsk, GitCredentials, type GitCredentialsAnswer } from './git-credentials.ts';
import { commandFor } from './pull-request-command.ts';
import {
  commitAll,
  defaultBranchOf,
  diffOf,
  hasCommit,
  type Position,
  positionOf,
  pushBranch,
  reportChanges,
  RepositoryWorkError,
} from './repository-work.ts';

/** Large repositories take minutes. After this long something is wrong. */
const CLONE_LIMIT_MS = 20 * 60_000;
/** For the report at the end of a turn, which waits for it. */
const REPORT_LIMIT_MS = 20_000;

/** What was cloned here, to find it again after the runtime or the machine was started again. */
const Cloned = z.object({
  fullName: z.string(),
  directory: z.string(),
  authenticated: z.boolean(),
  /** As the control plane knows it. */
  branch: z.string().nullable(),
  commit: z.string().nullable(),
  /** What the work is compared with. */
  base: z.string().nullable().default(null),
  /** Identifies the report that the control plane has. Null: it has none. */
  report: z.string().nullable().default(null),
  /** What the harness session was told about it last. */
  told: z.string().nullable().default(null),
});
type Cloned = z.infer<typeof Cloned>;

/** For the person who waits for the turn. */
const SENTENCES: Record<GitCloneProblem, string> = {
  no_access: 'it does not exist, or the git account of this session has no access to it',
  ref_not_found: 'the branch, tag or commit does not exist',
  account_unavailable: 'the git account of this session is not connected any more',
  not_allowed: 'it is not allowed here',
  unreachable: 'its host could not be reached',
  git_missing: 'git is not installed on the machine',
  failed: 'git reported an error, which is in the log of the machine',
};

export class CloneFailedError extends Error {
  override readonly name = 'CloneFailedError';
}

/** The repository of the session on this machine: at most one, cloned before the first turn. */
export class SessionRepositoryClone {
  readonly #workdir: string;
  readonly #stateDir: string;
  readonly #credentials: GitCredentials;
  readonly #log: Logger;
  #cloned: Cloned | undefined;

  constructor({
    workdir,
    ask,
    log,
  }: {
    workdir: string;
    ask: (ask: GitAsk) => Promise<GitCredentialsAnswer>;
    log: Logger;
  }) {
    this.#workdir = workdir;
    this.#stateDir = join(workdir, '.yoke', 'git');
    this.#credentials = new GitCredentials(this.#stateDir, ask);
    this.#log = log;
  }

  /** Where people and turns work: the repository, or without one the working directory. */
  get directory(): string {
    return this.#cloned ? join(this.#workdir, this.#cloned.directory) : this.#workdir;
  }

  /** The branch that the work in a directory is compared with. Undefined: it is not this repository. */
  baseOf(directory: string): string | null | undefined {
    return this.#cloned && directory.endsWith(`/${this.#cloned.directory}`) ? this.#cloned.base : undefined;
  }

  /** Goes on with what an earlier runtime process cloned, so that git works before the next turn. */
  async resume(): Promise<void> {
    try {
      const cloned = Cloned.parse(JSON.parse(await readFile(this.#stateFile, 'utf8')));
      if (!existsSync(join(this.#workdir, cloned.directory))) return;
      this.#cloned = cloned;
      if (cloned.authenticated) await this.#credentials.open();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.#log.warn({ err: error }, 'could not go on with the repository of the session');
      }
    }
  }

  close(): Promise<void> {
    return this.#credentials.close();
  }

  /**
   * Clones the repository unless it is there. Rejects with a `CloneFailedError` for the person, after
   * the event about it. The next turn then tries again.
   */
  async prepare(
    repository: TurnRepository,
    emit: (event: RepositoryEvent) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    if (repository.authenticated) await this.#credentials.open();
    if (this.#cloned?.fullName === repository.fullName && existsSync(this.directory)) return;
    await emit({ type: 'repository.cloning' });
    const since = performance.now();
    const limit = AbortSignal.timeout(CLONE_LIMIT_MS);
    try {
      const { missingRef, ...cloned } = await this.#clone(repository, AbortSignal.any([signal, limit]));
      const { branch, commit, base: baseBranch } = cloned;
      const seconds = Math.round((performance.now() - since) / 100) / 10;
      await emit({ type: 'repository.cloned', branch, commit, seconds, missingRef, baseBranch });
    } catch (error) {
      // Somebody stopped the turn, which says enough.
      signal.throwIfAborted();
      const { refusal } = this.#credentials;
      const problem =
        refusal?.problem ??
        (limit.aborted ? 'unreachable' : error instanceof GitError ? error.problem : 'failed');
      this.#log.warn({ err: error, problem }, 'could not clone the repository');
      await emit({ type: 'repository.clone_failed', problem });
      const why = refusal?.error ?? SENTENCES[problem];
      throw new CloneFailedError(`could not clone ${repository.fullName}: ${why}`);
    }
  }

  /** Reads the repository as it is now. Rejects when it is gone. */
  changes(): Promise<RepositoryChanges> {
    return reportChanges(this.directory, this.#cloned?.base ?? null, AbortSignal.timeout(REPORT_LIMIT_MS));
  }

  /**
   * What the agent is told in front of a message: once in each session of the harness, and again when
   * something about it changed. Undefined when it knows.
   */
  async noteFor(
    repository: TurnRepository,
    { harnessSessionId, input }: { harnessSessionId: string | null; input: string },
  ): Promise<string | undefined> {
    const cloned = this.#cloned;
    if (!cloned) return undefined;
    // A harness only takes its own commands at the start of a message. The next one is as good.
    if (input.startsWith('/')) return undefined;
    const note = repositoryNote(repository, { directory: this.directory, base: cloned.base });
    if (harnessSessionId !== null && cloned.told === note) return undefined;
    await this.#remember({ ...cloned, told: note });
    return note;
  }

  /** What the turn did to the repository that the control plane does not know of yet. */
  async afterTurn(): Promise<RepositoryEvent[]> {
    const before = this.#cloned;
    if (!before) return [];
    try {
      const { directory } = this;
      const changes = await reportChanges(directory, before.base, AbortSignal.timeout(REPORT_LIMIT_MS));
      const { branch, commit } = changes;
      const events: RepositoryEvent[] = [];
      if (branch !== before.branch || commit !== before.commit) {
        events.push({ type: 'repository.moved', branch, commit });
      }
      const report = fingerprint(changes);
      const { files, ahead, uncommitted } = changes.counts;
      const isNews = before.report === null ? files + ahead + uncommitted > 0 : report !== before.report;
      if (isNews) events.push({ type: 'repository.changes', changes });
      await this.#remember({ ...before, branch, commit, report: isNews ? report : before.report });
      return events;
    } catch (error) {
      // An agent can do anything to its files, such as deleting the repository.
      this.#log.warn({ err: error }, 'could not read the state of the repository');
      return [];
    }
  }

  /** Does what a person asked for between turns. Never rejects. */
  async perform(
    action: RepositoryAction,
    { author, signal }: { author: CommitAuthor | null; signal: AbortSignal },
  ): Promise<RepositoryOutcome> {
    const fail = (problem: Extract<RepositoryOutcome, { ok: false }>['problem'], error: string) =>
      ({ ok: false, problem, error: error.slice(-4_000) }) as const;
    const cloned = this.#cloned;
    if (!cloned || !existsSync(join(this.directory, '.git'))) {
      return fail('not_cloned', 'the repository is not on the machine; the next message clones it');
    }
    const { directory } = this;
    const { base } = cloned;
    const done = { ok: true, changes: null, diff: null, commit: null, pushed: null } as const;
    try {
      if (action.kind === 'diff')
        return { ...done, diff: await diffOf(directory, base, action.path, signal) };
      let commit = null;
      let pushed = null;
      if (action.kind === 'commit') {
        commit = await commitAll(directory, base, { message: action.message, author, signal });
      } else if (action.kind === 'push') {
        pushed = await this.#online(() => pushBranch(directory, base, signal), signal);
      } else {
        // Without its host there is still something to say about the work here.
        await this.#online(() => git(directory, ['fetch', '--quiet', 'origin'], { signal }), signal).catch(
          (error: unknown) => {
            signal.throwIfAborted();
            this.#log.warn({ err: error }, 'could not ask the host for what is new');
          },
        );
      }
      const changes = await reportChanges(directory, base, signal);
      await this.#know(changes);
      return { ...done, changes, commit, pushed };
    } catch (error) {
      if (error instanceof RepositoryWorkError) return fail(error.problem, error.message);
      this.#log.warn({ err: error, action: action.kind }, 'could not work on the repository');
      if (signal.aborted) return fail('timed_out', 'it took too long');
      const { refusal } = this.#credentials;
      if (refusal) return fail(refusal.problem, refusal.error);
      const problem = error instanceof GitError ? error.problem : 'failed';
      return fail(
        problem,
        problem === 'failed' && error instanceof GitError ? error.output : SENTENCES[problem],
      );
    }
  }

  /** The control plane gets this report, so the next turn does not repeat it. */
  async #know(changes: RepositoryChanges): Promise<void> {
    if (!this.#cloned) return;
    const { branch, commit } = changes;
    await this.#remember({ ...this.#cloned, branch, commit, report: fingerprint(changes) });
  }

  /** Runs something that signs in to the host. When a credential was refused, once more with a new one. */
  async #online<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    this.#credentials.forget();
    try {
      return await work();
    } catch (error) {
      // The host refused a credential that was good a moment ago. The next one is a new one.
      if (signal.aborted || !this.#credentials.wasRefused) throw error;
      this.#credentials.forget();
      return work();
    }
  }

  get #stateFile(): string {
    return join(this.#stateDir, 'repository.json');
  }

  async #remember(cloned: Cloned): Promise<void> {
    await writeFile(this.#stateFile, JSON.stringify(cloned), { mode: 0o600 });
    this.#cloned = cloned;
  }

  /** Clones next to its place and moves it there when it is complete. */
  async #clone(
    repository: TurnRepository,
    signal: AbortSignal,
  ): Promise<Position & { base: string | null; missingRef: string | null }> {
    const { fullName, cloneUrl, ref, fallbackRef, authenticated, author } = repository;
    await mkdir(this.#stateDir, { recursive: true, mode: 0o700 });
    const parent = await mkdtemp(join(this.#stateDir, 'clone-'));
    const target = join(parent, 'repository');
    const config = {
      // The empty value turns off helpers of the machine, which could store what they see.
      'credential.helper': authenticated ? ['', this.#credentials.helper] : [''],
      'credential.useHttpPath': ['true'],
      ...(author && { 'user.name': [author.name], 'user.email': [author.email] }),
    };
    const options = Object.entries(config).flatMap(([name, values]) =>
      values.flatMap((value) => ['-c', `${name}=${value}`]),
    );
    try {
      // Files come with the checkout, and older versions of them when somebody looks at them.
      const args = ['clone', '--quiet', '--no-checkout', '--filter=blob:none', ...options];
      await this.#online(() => git(parent, [...args, '--', cloneUrl, target], { signal }), signal);
      let missingRef: string | null = null;
      if (!(await checkOut(target, ref, signal))) {
        if (ref === fallbackRef || !(await checkOut(target, fallbackRef, signal))) {
          throw new GitError('ref_not_found', 'the repository does not have the ref');
        }
        missingRef = ref;
      }
      const first = await positionOf(target);
      const base = repository.baseBranch ?? first.branch ?? (await defaultBranchOf(target));
      // A branch that the session had already goes on. Anything else gets one of its own.
      const isOwn = ref !== fallbackRef && missingRef === null;
      if (repository.workBranch && !isOwn && first.commit !== null) {
        await makeBranch(target, repository.workBranch, signal);
      }
      const position = await positionOf(target);
      const directory = freeName(this.#workdir, fullName);
      await rename(target, join(this.#workdir, directory));
      await this.#remember({
        fullName,
        directory,
        authenticated,
        ...position,
        base: first.commit === null ? null : base,
        report: null,
        told: null,
      });
      return { ...position, base: first.commit === null ? null : base, missingRef };
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  }
}

/** Short, and without anything that depends on the harness. */
function repositoryNote(
  { fullName, host, authenticated, agentPullRequests }: TurnRepository,
  { directory, base }: { directory: string; base: string | null },
): string {
  const { example, name } = commandFor(host);
  const lines = [
    `The repository ${fullName} is cloned at ${directory}, which is the working directory.`,
    ...(base === null ? [] : [`Its base branch is ${base}. Commit on the branch that is checked out.`]),
    authenticated
      ? '`git push` signs in by itself, as the person of this session. No token or login is needed.'
      : `It was cloned without a git account, so nothing can be pushed and no ${name} opened. If that is needed, say that the session has to be started with a connected git account.`,
    ...(authenticated && agentPullRequests
      ? [`When asked for a ${name}, push the branch and run \`${example}\`. The command is installed.`]
      : []),
  ];
  return `[Environment of this session, not written by the person: ${lines.join(' ')}]`;
}

/** The name of the repository, unless something else has it here. */
function freeName(workdir: string, fullName: string): string {
  const name = fullName.split('/').at(-1) ?? 'repository';
  const names = [name, ...Array.from({ length: 100 }, (_, index) => `${name}-${String(index + 2)}`)];
  const free = names.find((candidate) => !existsSync(join(workdir, candidate)));
  if (free === undefined) throw new GitError('failed', 'there is no free name for the repository');
  return free;
}

const fingerprint = (changes: RepositoryChanges): string =>
  createHash('sha256').update(JSON.stringify(changes)).digest('hex');

/** Under another name when the host has this one already. */
async function makeBranch(directory: string, wanted: string, signal: AbortSignal): Promise<void> {
  let name = wanted;
  for (let number = 2; await hasCommit(directory, `refs/remotes/origin/${name}`); number++) {
    name = `${wanted}-${String(number)}`;
  }
  // The files are there already, and `-B` takes the name also when that is what is checked out.
  await git(directory, ['checkout', '--quiet', '--no-track', '-B', name], { signal });
}

/** Checks out a branch, a tag or a commit, or the default branch. False when there is no such thing. */
async function checkOut(directory: string, ref: string | null, signal: AbortSignal): Promise<boolean> {
  const has = (name: string) => hasCommit(directory, name);
  const run = async (...args: string[]) => {
    await git(directory, ['checkout', '--quiet', '--force', ...args], { signal });
    return true;
  };
  if (ref === null) {
    // A repository without any commit has nothing to check out.
    return (await has('HEAD')) ? run() : true;
  }
  if (await has(`refs/remotes/origin/${ref}`)) return run('-B', ref, '--track', `refs/remotes/origin/${ref}`);
  if (await has(`refs/tags/${ref}`)) return run('--detach', `refs/tags/${ref}`);
  if (!/^[0-9a-f]{7,64}$/.test(ref)) return false;
  if (!(await has(ref))) {
    // Hosts also give commits that no branch has, by their whole name.
    if (!GitCommit.safeParse(ref).success) return false;
    try {
      await git(directory, ['fetch', '--quiet', 'origin', ref], { signal });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof GitError && !['unreachable', 'no_access'].includes(error.problem)) return false;
      throw error;
    }
  }
  return run('--detach', ref);
}
