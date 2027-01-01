import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type CloneProgress,
  type CommitAuthor,
  type GitCloneProblem,
  GitCommit,
  type RepositoryClone,
  type RepositoryTask,
  type RepositoryChanges,
  type RepositoryEvent,
  type RepositoryOutcome,
  type TurnGitHost,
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
  /** Null from an earlier version of the runtime, or from a control plane that gives none. */
  id: z.string().nullable().default(null),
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
  /** Cloned between turns. No turn was told of it yet, so one that does not name it says nothing. */
  added: z.boolean().default(false),
});
type Cloned = z.infer<typeof Cloned>;

const State = z.object({
  /** In the order of the session. */
  clones: z.array(Cloned),
  /**
   * Where the harness session works: a name below the working directory, or empty for that itself. It stays
   * while the harness session goes on, which some harnesses find by its directory. Null: no turn ran yet.
   */
  home: z.string().nullable(),
  /** What the harness session was told about them last. */
  told: z.string().nullable(),
});
type State = z.infer<typeof State>;
/** Of an earlier version, which knew one repository. */
const Alone = Cloned.extend({ told: z.string().nullable().default(null) });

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

const SENTENCES_NOT_CLONED = 'the repository is not on the machine; the next message clones it';
const STATE_FILE = 'repositories.json';

export class CloneFailedError extends Error {
  override readonly name = 'CloneFailedError';
  readonly why: string;
  readonly problem: GitCloneProblem;

  constructor(fullName: string, why: string, problem: GitCloneProblem) {
    super(`could not clone ${fullName}: ${why}`);
    this.why = why;
    this.problem = problem;
  }
}

/** Waits for something that goes on without whoever waits. Rejects when the signal says to stop waiting. */
export async function untilAborted(work: Promise<unknown>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  let stop: () => void = () => undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    stop = () => {
      reject(signal.reason as Error);
    };
  });
  signal.addEventListener('abort', stop, { once: true });
  try {
    await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

type Emit = (event: RepositoryEvent) => Promise<void>;

type Report = (progress: CloneProgress) => Promise<void>;

/** A clone that is over by then says nothing. */
const PROGRESS_EVERY_MS = 1_000;
const PROGRESS_STEP = 5;

/** Passes on how far a clone is: now and then, and only what is worth a look. */
export class ProgressReport {
  readonly #report: Report;
  readonly #onError: (error: unknown) => void;
  #at = performance.now();
  #last: CloneProgress | undefined;
  /** Ends when all of it is sent. Never rejects. */
  sent: Promise<void> = Promise.resolve();

  constructor(report: Report, onError: (error: unknown) => void) {
    this.#report = report;
    this.#onError = onError;
  }

  /** For the lines of git in this phase, which begins now. */
  reader(phase: CloneProgress['phase']): (line: string) => void {
    this.#tell({ phase, percent: null });
    return (line) => {
      const percent = /^(?:Receiving objects|Updating files): +(\d+)%/.exec(line)?.[1];
      if (percent !== undefined) this.#tell({ phase, percent: Math.min(100, Number(percent)) });
    };
  }

  #tell(progress: CloneProgress): void {
    const now = performance.now();
    const last = this.#last;
    const isStep =
      last?.phase !== progress.phase || (progress.percent ?? 0) >= (last.percent ?? 0) + PROGRESS_STEP;
    if (!isStep || now - this.#at < PROGRESS_EVERY_MS) return;
    this.#at = now;
    this.#last = progress;
    this.sent = this.sent.then(() => this.#report(progress)).catch(this.#onError);
  }
}

/** One that the turn has to do without. */
interface Missing {
  fullName: string;
  why: string;
}

/** The repositories of the session on this machine, side by side, each cloned before the first turn with it. */
export class SessionRepositories {
  readonly #workdir: string;
  readonly #stateDir: string;
  readonly #credentials: GitCredentials;
  readonly #log: Logger;
  #state: State = { clones: [], home: null, told: null };
  /** One clone after the other: a turn and a person can want the same one. */
  #cloning: Promise<unknown> = Promise.resolve();
  #writing: Promise<unknown> = Promise.resolve();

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

  /** Where people and turns work: a repository, or without one the working directory. */
  get directory(): string {
    return join(this.#workdir, this.#state.home ?? this.#state.clones[0]?.directory ?? '');
  }

  /** Whether a turn had a repository here. The harness session may still depend on where that was. */
  get isUsed(): boolean {
    const { clones, home, told } = this.#state;
    return clones.length > 0 || Boolean(told) || (home !== null && home !== '');
  }

  /** The branch that the work in a directory is compared with. Undefined: it is none of the session's. */
  baseOf(directory: string): string | null | undefined {
    return this.#state.clones.find((one) => directory.endsWith(`/${one.directory}`))?.base;
  }

  /** Goes on with what an earlier runtime process cloned, so that git works before the next turn. */
  async resume(): Promise<void> {
    try {
      const state = await this.#stored();
      const clones = state.clones.filter(({ directory }) => existsSync(join(this.#workdir, directory)));
      this.#state = { ...state, clones };
      if (clones.some(({ authenticated }) => authenticated)) await this.#credentials.open();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.#log.warn({ err: error }, 'could not go on with the repositories of the session');
      }
    }
  }

  async #stored(): Promise<State> {
    const read = async (name: string): Promise<unknown> =>
      JSON.parse(await readFile(join(this.#stateDir, name), 'utf8'));
    try {
      return State.parse(await read(STATE_FILE));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const { told, ...clone } = Alone.parse(await read('repository.json'));
      return { clones: [clone], home: clone.directory, told };
    }
  }

  close(): Promise<void> {
    return this.#credentials.close();
  }

  /**
   * Clones what is not there yet, and chooses where the harness works. Rejects with a `CloneFailedError`
   * for the person when that cannot be cloned, after the event about it. The turn goes on without any other
   * one, and without the first when only the git account is missing: that is in the answer. The next turn
   * tries again.
   */
  async prepare(
    repositories: readonly TurnRepository[],
    { harnessSessionId, emit, signal }: { harnessSessionId: string | null; emit: Emit; signal: AbortSignal },
  ): Promise<Missing[]> {
    const missing: Missing[] = [];
    // A harness session that goes on stays where it is.
    const home = harnessSessionId === null ? undefined : (this.#state.home ?? '');
    for (const [index, repository] of repositories.entries()) {
      try {
        await this.#prepareOne(repository, emit, signal);
      } catch (error) {
        if (!(error instanceof CloneFailedError)) throw error;
        const isHome =
          home === undefined
            ? index === 0 && error.problem !== 'account_unavailable'
            : !existsSync(this.directory);
        if (isHome) throw error;
        missing.push({ fullName: repository.fullName, why: error.why });
      }
    }
    const named = repositories.flatMap((repository) => this.#find(repository) ?? []);
    const added = this.#state.clones.filter((cloned) => cloned.added && !named.includes(cloned));
    const clones = [...named.map((cloned) => ({ ...cloned, added: false })), ...added].filter((cloned) =>
      existsSync(this.#pathOf(cloned)),
    );
    await this.#remember({ clones, home: home ?? clones[0]?.directory ?? '' });
    return missing;
  }

  /** Git asks for credentials outside the clones too. The variables make every git below a turn do that. */
  async reach(hosts: readonly TurnGitHost[]): Promise<Record<string, string>> {
    if (hosts.length === 0) return {};
    await this.#credentials.open();
    const settings = hosts.flatMap(({ url }) => [
      // The empty value turns off helpers of the machine, which could store what they see.
      [`credential.${url}.helper`, ''],
      [`credential.${url}.helper`, this.#credentials.helper],
      [`credential.${url}.useHttpPath`, 'true'],
    ]);
    return Object.fromEntries([
      ['GIT_CONFIG_COUNT', String(settings.length)],
      ...settings.flatMap(([key = '', value = ''], index) => [
        [`GIT_CONFIG_KEY_${String(index)}`, key],
        [`GIT_CONFIG_VALUE_${String(index)}`, value],
      ]),
    ]) as Record<string, string>;
  }

  #find({ id, fullName }: Pick<TurnRepository, 'id' | 'fullName'>): Cloned | undefined {
    const { clones } = this.#state;
    return (
      clones.find((cloned) => id !== undefined && cloned.id === id) ??
      clones.find((cloned) => (id === undefined || cloned.id === null) && cloned.fullName === fullName)
    );
  }

  #pathOf({ directory }: Cloned): string {
    return join(this.#workdir, directory);
  }

  async #prepareOne(repository: TurnRepository, emitAny: Emit, signal: AbortSignal): Promise<void> {
    const { id } = repository;
    const emit: Emit = (event) => emitAny({ ...event, ...(id !== undefined && { repositoryId: id }) });
    if (repository.authenticated) await this.#credentials.open();
    await this.#alone(async () => {
      const known = this.#find(repository);
      if (known && existsSync(this.#pathOf(known))) {
        if (id !== undefined && known.id === null) await this.#replace(known, { ...known, id });
        return;
      }
      await emit({ type: 'repository.cloning' });
      try {
        const report = (progress: CloneProgress) => emit({ type: 'repository.clone_progress', ...progress });
        const cloned = await this.#cloneInTime(repository, signal, report);
        await emit({ type: 'repository.cloned', ...cloned });
      } catch (error) {
        if (error instanceof CloneFailedError) {
          await emit({ type: 'repository.clone_failed', problem: error.problem });
        }
        throw error;
      }
    }, signal);
  }

  /** Waits for its turn, and not longer than the signal lets it. */
  async #alone<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    const before = this.#cloning;
    const mine = (async () => {
      await untilAborted(before, signal);
      return work();
    })();
    this.#cloning = Promise.allSettled([before, mine]);
    return mine;
  }

  /** Rejects with a `CloneFailedError`, or with the reason of the signal. */
  async #cloneInTime(
    repository: TurnRepository,
    signal: AbortSignal,
    report: Report,
  ): Promise<RepositoryClone> {
    const since = performance.now();
    const limit = AbortSignal.timeout(CLONE_LIMIT_MS);
    const progress = new ProgressReport(report, (error) => {
      this.#log.warn({ err: error }, 'could not say how far a clone is');
    });
    try {
      const cloned = await this.#clone(repository, AbortSignal.any([signal, limit]), progress);
      const { branch, commit, directory, base: baseBranch, missingRef } = cloned;
      const seconds = Math.round((performance.now() - since) / 100) / 10;
      return { branch, commit, seconds, missingRef, baseBranch, directory };
    } catch (error) {
      // Somebody stopped the turn, which says enough.
      signal.throwIfAborted();
      const { refusal } = this.#credentials;
      const problem =
        refusal?.problem ??
        (limit.aborted ? 'unreachable' : error instanceof GitError ? error.problem : 'failed');
      this.#log.warn({ err: error, problem }, 'could not clone the repository');
      throw new CloneFailedError(repository.fullName, refusal?.error ?? SENTENCES[problem], problem);
    } finally {
      // What comes next is about how it ended.
      await progress.sent;
    }
  }

  /** Clones one that a person added between turns, or while a turn works on others. Never rejects. */
  async add(
    repository: TurnRepository,
    signal: AbortSignal,
    report: Report = () => Promise.resolve(),
  ): Promise<RepositoryOutcome> {
    const { id = null } = repository;
    try {
      if (repository.authenticated) await this.#credentials.open();
      const clone = await this.#alone(async (): Promise<RepositoryClone> => {
        const known = this.#find(repository);
        if (!known || !existsSync(this.#pathOf(known))) {
          const cloned = await this.#cloneInTime(repository, signal, report);
          const now = this.#find(repository);
          if (now) await this.#replace(now, { ...now, id, added: true });
          return cloned;
        }
        const { branch, commit, base: baseBranch, directory } = known;
        return { branch, commit, seconds: 0, missingRef: null, baseBranch, directory };
      }, signal);
      return { ok: true, changes: null, diff: null, commit: null, pushed: null, clone };
    } catch (error) {
      if (error instanceof CloneFailedError) {
        return { ok: false, problem: error.problem, error: error.why.slice(-4_000) };
      }
      this.#log.warn({ err: error }, 'could not add a repository');
      const problem = signal.aborted ? 'unreachable' : 'failed';
      return { ok: false, problem, error: SENTENCES[problem] };
    }
  }

  /**
   * One that a person took out of the session. Its files stay unless they shall go. The directory where the
   * harness session works stays in any case, without anything in it: some do not start without it.
   */
  async forget(repositoryId: string, deleteFiles: boolean, signal: AbortSignal): Promise<RepositoryOutcome> {
    const done = { ok: true, changes: null, diff: null, commit: null, pushed: null } as const;
    try {
      return await this.#alone(async () => {
        const { clones, home } = this.#state;
        const cloned = clones.find(({ id }) => id === repositoryId);
        if (!cloned) return done;
        await this.#remember({ clones: clones.filter((one) => one !== cloned) });
        if (!deleteFiles) return done;
        const path = this.#pathOf(cloned);
        await rm(path, { recursive: true, force: true });
        if (home === cloned.directory) await mkdir(path);
        return done;
      }, signal);
    } catch (error) {
      this.#log.warn({ err: error }, 'could not remove a repository');
      return { ok: false, problem: 'failed', error: 'its files could not be deleted' };
    }
  }

  /** Reads a repository as it is now. Rejects when it is gone. */
  changes(repository: TurnRepository): Promise<RepositoryChanges> {
    const cloned = this.#find(repository);
    if (!cloned) return Promise.reject(new Error(SENTENCES_NOT_CLONED));
    return reportChanges(this.#pathOf(cloned), cloned.base, AbortSignal.timeout(REPORT_LIMIT_MS));
  }

  /** The one that a directory is in. */
  async around(
    directory: string,
    repositories: readonly TurnRepository[],
  ): Promise<TurnRepository | undefined> {
    const real = async (path: string) => realpath(path).catch(() => path);
    const inside = await real(directory);
    for (const repository of repositories) {
      const cloned = this.#find(repository);
      if (!cloned) continue;
      const path = await real(this.#pathOf(cloned));
      if (inside === path || inside.startsWith(`${path}/`)) return repository;
    }
    return undefined;
  }

  /**
   * What the agent is told in front of a message: once in each session of the harness, and again when
   * something about it changed. Undefined when it knows.
   */
  async noteFor(
    { repositories, gitHosts, missing, outputs }: Omit<NoteInput, 'directory' | 'clones'>,
    { harnessSessionId, input }: { harnessSessionId: string | null; input: string },
  ): Promise<string | undefined> {
    // A harness only takes its own commands at the start of a message. The next one is as good.
    if (input.startsWith('/')) return undefined;
    const clones = repositories.flatMap((repository) => {
      const cloned = this.#find(repository);
      return cloned ? [{ repository, base: cloned.base, directory: this.#pathOf(cloned) }] : [];
    });
    const about = repositoryNote({ clones, gitHosts, missing, directory: this.directory }).join(' ');
    const isFirst = harnessSessionId === null || this.#state.told === null;
    if (!isFirst && this.#state.told === about) return undefined;
    await this.#remember({ told: about });
    const lines = isFirst
      ? [about, outputs === undefined ? '' : outputsNote(outputs)].filter((line) => line !== '')
      : ['The repositories of this session changed. Only this counts now:', about || 'It has none any more.'];
    return lines.length === 0
      ? undefined
      : `[Environment of this session, not written by the person: ${lines.join(' ')}]`;
  }

  /** What the turn did to the repositories that the control plane does not know of yet. */
  async afterTurn(): Promise<RepositoryEvent[]> {
    const events: RepositoryEvent[] = [];
    for (const cloned of this.#state.clones) {
      const which = cloned.id === null ? {} : { repositoryId: cloned.id };
      events.push(...(await this.#afterTurn(cloned)).map((event) => ({ ...event, ...which })));
    }
    return events;
  }

  async #afterTurn(before: Cloned): Promise<RepositoryEvent[]> {
    try {
      const limit = AbortSignal.timeout(REPORT_LIMIT_MS);
      const changes = await reportChanges(this.#pathOf(before), before.base, limit);
      const { branch, commit } = changes;
      const events: RepositoryEvent[] = [];
      if (branch !== before.branch || commit !== before.commit) {
        events.push({ type: 'repository.moved', branch, commit });
      }
      const report = fingerprint(changes);
      const { files, ahead, uncommitted } = changes.counts;
      const isNews = before.report === null ? files + ahead + uncommitted > 0 : report !== before.report;
      if (isNews) events.push({ type: 'repository.changes', changes });
      await this.#replace(before, { ...before, branch, commit, report: isNews ? report : before.report });
      return events;
    } catch (error) {
      // An agent can do anything to its files, such as deleting the repository.
      this.#log.warn({ err: error }, 'could not read the state of the repository');
      return [];
    }
  }

  /** Does what a person asked for between turns, in the first repository unless one is named. Never rejects. */
  async perform(
    action: Exclude<RepositoryTask, { kind: 'clone' | 'forget' }>,
    {
      repositoryId,
      author,
      signal,
    }: { repositoryId?: string | undefined; author: CommitAuthor | null; signal: AbortSignal },
  ): Promise<RepositoryOutcome> {
    const fail = (problem: Extract<RepositoryOutcome, { ok: false }>['problem'], error: string) =>
      ({ ok: false, problem, error: error.slice(-4_000) }) as const;
    const { clones } = this.#state;
    const cloned =
      repositoryId === undefined
        ? clones[0]
        : (clones.find(({ id }) => id === repositoryId) ?? clones.find(({ id }) => id === null));
    if (!cloned || !existsSync(join(this.#pathOf(cloned), '.git'))) {
      return fail('not_cloned', SENTENCES_NOT_CLONED);
    }
    const directory = this.#pathOf(cloned);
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
      // The control plane gets this report, so the next turn does not repeat it.
      const { branch, commit: at } = changes;
      await this.#replace(cloned, { ...cloned, branch, commit: at, report: fingerprint(changes) });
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

  async #remember(change: Partial<State>): Promise<void> {
    // At once, so that nobody else changes what was before.
    const state = { ...this.#state, ...change };
    this.#state = state;
    // A session without repositories leaves no files.
    if (state.clones.length === 0 && !existsSync(this.#stateDir)) return;
    const writing = this.#writing.then(async () => {
      await mkdir(this.#stateDir, { recursive: true, mode: 0o700 });
      await writeFile(join(this.#stateDir, STATE_FILE), JSON.stringify(this.#state), { mode: 0o600 });
    });
    this.#writing = writing.catch(() => undefined);
    await writing;
  }

  /** Puts a clone in the place of what was known of it, or behind the others. */
  #replace(before: Cloned | undefined, cloned: Cloned): Promise<void> {
    const { clones } = this.#state;
    const at = clones.findIndex(({ directory }) => directory === before?.directory);
    return this.#remember({ clones: at < 0 ? [...clones, cloned] : clones.with(at, cloned) });
  }

  /** Clones next to its place and moves it there when it is complete. */
  async #clone(
    repository: TurnRepository,
    signal: AbortSignal,
    progress: ProgressReport,
  ): Promise<Position & { directory: string; base: string | null; missingRef: string | null }> {
    const { id = null, fullName, cloneUrl, ref, fallbackRef, authenticated, author } = repository;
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
      const args = ['clone', '--progress', '--no-checkout', '--filter=blob:none', ...options];
      const onProgress = progress.reader('history');
      await this.#online(
        () => git(parent, [...args, '--', cloneUrl, target], { signal, onProgress }),
        signal,
      );
      const onFiles = progress.reader('files');
      let missingRef: string | null = null;
      if (!(await checkOut(target, ref, signal, onFiles))) {
        if (ref === fallbackRef || !(await checkOut(target, fallbackRef, signal, onFiles))) {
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
      const cloned = { ...position, directory, base: first.commit === null ? null : base };
      await this.#replace(this.#find(repository), {
        ...cloned,
        ...{ id, fullName, authenticated, report: null, added: false },
      });
      return { ...cloned, missingRef };
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  }
}

interface NoteInput {
  repositories: readonly TurnRepository[];
  gitHosts: readonly TurnGitHost[];
  missing: readonly Missing[];
  clones: readonly { repository: TurnRepository; base: string | null; directory: string }[];
  /** Where the harness works. */
  directory: string;
  /** The directory whose files are kept for the person. Undefined: nothing is kept. */
  outputs?: string | undefined;
}

/** Short, and without anything that depends on the harness. */
function repositoryNote({
  clones,
  gitHosts,
  missing,
  directory,
}: Omit<NoteInput, 'repositories' | 'outputs'>): string[] {
  const [first] = clones;
  const lines: string[] = [];
  if (first && clones.length === 1 && first.directory === directory) {
    const { repository, base } = first;
    lines.push(
      `The repository ${repository.fullName} is cloned at ${directory}, which is the working directory.`,
      ...(base === null ? [] : [`Its base branch is ${base}. Commit on the branch that is checked out.`]),
    );
  } else if (first) {
    const list = clones.map(
      ({ repository, base, directory: at }) =>
        `${repository.fullName} at ${at}${base === null ? '' : ` with the base branch ${base}`}`,
    );
    lines.push(
      `These repositories are cloned, each with its own history: ${list.join('; ')}.`,
      `The working directory is ${directory}. Commit on the branch that is checked out in each.`,
    );
  }
  for (const { fullName, why } of missing) lines.push(`${fullName} could not be cloned: ${why}.`);
  const signedIn = clones.filter(({ repository }) => repository.authenticated);
  const others = clones.filter(({ repository }) => !repository.authenticated);
  if (signedIn.length > 0) {
    lines.push('`git push` signs in by itself, as the person of this session. No token or login is needed.');
  }
  if (others.length > 0) {
    const what =
      clones.length === 1 ? 'It was' : `${nameAll(others)} ${others.length === 1 ? 'was' : 'were'}`;
    const names = [...new Set(others.map(({ repository }) => commandFor(repository.host).name))];
    lines.push(
      `${what} cloned without a git account, so nothing can be pushed and no ${names.join(' or ')} opened. If that is needed, say that the session has to be started with a connected git account.`,
    );
  }
  const commands = signedIn.filter(({ repository }) => repository.agentPullRequests);
  for (const host of new Set(commands.map(({ repository }) => repository.host))) {
    const { example, name } = commandFor(host);
    const where = clones.length === 1 ? '' : ' in the directory of its repository';
    lines.push(
      `When asked for a ${name}, push the branch and run \`${example}\`${where}. The command is installed.`,
    );
  }
  for (const { url, author } of gitHosts) {
    lines.push(
      `Other repositories at ${url} that the person can reach may be cloned by their https address too; git signs in by itself.${author ? ` Commit there as ${author.name} <${author.email}>.` : ''}`,
    );
  }
  return lines;
}

const outputsNote = (directory: string) =>
  `Files made for the person, such as a report, a chart or a result to save, go into ${directory}; create it if it is missing. They are kept for the person after this machine is gone. What belongs in a repository, or where the person names another place, goes there instead.`;

const nameAll = (clones: NoteInput['clones']) =>
  clones.map(({ repository }) => repository.fullName).join(' and ');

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
async function checkOut(
  directory: string,
  ref: string | null,
  signal: AbortSignal,
  onProgress: (line: string) => void,
): Promise<boolean> {
  const has = (name: string) => hasCommit(directory, name);
  const run = async (...args: string[]) => {
    await git(directory, ['checkout', '--quiet', '--progress', '--force', ...args], { signal, onProgress });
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
