import { isAbsolute, join } from 'node:path';
import {
  type ActivityOutput,
  BackgroundTask,
  type BackgroundAnswer,
  type HarnessKind,
  type MachineServersAnswer,
  MachineServersTask,
  MAX_ARTIFACT_BYTES,
  type WorkspaceAnswer,
  type WorkspaceOutcome,
  type WorkspaceOverview,
  type WorkspaceQuery,
  type WorkspaceRequest,
} from '@yoke/contracts';
import type { HarnessAdapter } from '@yoke/harness-adapters';
import type { Logger } from 'pino';
import { type ArtifactChannel, ArtifactSender, OUTPUTS_DIRECTORY } from './artifacts.ts';
import { GitError } from './git.ts';
import type { AgentProcesses } from './processes.ts';
import type { Redactor } from './redactor.ts';
import { WorkspaceError, WorkspaceFiles } from './workspace-files.ts';
import { WorkspaceHistory } from './workspace-history.ts';

export interface WorkspaceOptions {
  workdir: string;
  redactor: Redactor;
  log: Logger;
  /** Where the turn works: the repository of the session when it has one. */
  directory: () => string;
  baseOf: (directory: string) => string | null | undefined;
  openArtifact: () => ArtifactChannel;
  processes: AgentProcesses;
  getAdapter: (kind: HarnessKind) => HarnessAdapter;
  /** What an activity of the turn that runs has written. Undefined: nothing is known of it. */
  readOutput: (turnId: string, activityId: string, maxBytes: number) => ActivityOutput | undefined;
}

/** At once. Git starts processes, and the machine is there for the agent. */
const MAX_RUNNING = 4;
const MAX_WAITING = 32;

/** Answers questions about the files and the history on the machine, also while a turn runs. */
export class Workspace {
  readonly #options: WorkspaceOptions;
  readonly #files: WorkspaceFiles;
  readonly #history: WorkspaceHistory;
  readonly #artifacts: ArtifactSender;
  readonly #waiting: (() => void)[] = [];
  #running = 0;

  constructor(options: WorkspaceOptions) {
    this.#options = options;
    this.#files = new WorkspaceFiles(options.workdir, options.redactor);
    this.#history = new WorkspaceHistory({ files: this.#files, baseOf: options.baseOf });
    this.#artifacts = new ArtifactSender({
      files: this.#files,
      open: options.openArtifact,
      log: options.log,
    });
  }

  /** Never rejects. */
  async answer({
    task,
    maxSeconds,
  }: Pick<WorkspaceRequest, 'task' | 'maxSeconds'>): Promise<WorkspaceOutcome> {
    if (this.#waiting.length >= MAX_WAITING) {
      return {
        ok: false,
        problem: 'busy',
        error: 'the machine answers too many questions already; try again',
      };
    }
    const signal = AbortSignal.timeout(maxSeconds * 1_000);
    if (this.#running >= MAX_RUNNING) await new Promise<void>((resolve) => this.#waiting.push(resolve));
    this.#running++;
    try {
      signal.throwIfAborted();
      if (task.kind === 'keep') {
        return { ok: true, answer: { kind: 'keep', artifact: await this.#keep(task, signal) } };
      }
      const background = BackgroundTask.safeParse(task);
      if (background.success) {
        const answer = await this.#askAboutBackground(background.data);
        return { ok: true, answer: this.#options.redactor.value(answer) };
      }
      const servers = MachineServersTask.safeParse(task);
      if (servers.success) {
        const answer = await this.#askAboutServers(servers.data);
        return { ok: true, answer: this.#options.redactor.value(answer) };
      }
      const answer = await this.#ask(task as WorkspaceQuery, signal);
      // The bytes of a file are masked already.
      if (answer.kind === 'file') return { ok: true, answer };
      return { ok: true, answer: this.#options.redactor.value(answer) };
    } catch (error) {
      return this.#refusal(error, signal, task.kind);
    } finally {
      this.#running--;
      this.#waiting.shift()?.();
    }
  }

  #ask(query: WorkspaceQuery, signal: AbortSignal): Promise<WorkspaceAnswer> {
    switch (query.kind) {
      case 'overview':
        return this.#history.overview(signal).then((overview) => ({ kind: 'overview', ...overview }));
      case 'list':
        return this.#files.list(query, signal);
      case 'search':
        return this.#files.search(query, signal);
      case 'file':
        return this.#files.read(query, signal);
      case 'log':
        return this.#history.log(query, signal);
      case 'commit':
        return this.#history.commit(query, signal);
      case 'compare':
        return this.#history.compare(query, signal);
      case 'diff':
        return this.#history.diff(query, signal);
    }
  }

  async #askAboutBackground(task: BackgroundTask): Promise<BackgroundAnswer> {
    const { processes, readOutput } = this.#options;
    switch (task.kind) {
      case 'processes':
        return { kind: 'processes', processes: await processes.list() };
      case 'end_process':
        if (!(await processes.end(task.processId))) {
          throw new WorkspaceError('not_found', 'this process has already ended');
        }
        return { kind: 'end_process' };
      case 'activity_output': {
        const output = readOutput(task.turnId, task.activityId, task.maxBytes);
        if (!output) throw new WorkspaceError('not_found', 'the machine has no output of this any more');
        return { kind: 'activity_output', ...output };
      }
    }
  }

  async #askAboutServers(task: MachineServersTask): Promise<MachineServersAnswer> {
    const { getAdapter, workdir: stateDir, directory } = this.#options;
    const own = getAdapter(task.harness).ownServers;
    const place = { workdir: directory(), stateDir };
    if (task.kind === 'servers') {
      return { kind: 'servers', servers: (await own?.list(place, task.use)) ?? [] };
    }
    if (!(await own?.remove(place, task))) {
      throw new WorkspaceError('not_found', 'this machine has no such MCP server any more');
    }
    return { kind: 'remove_server' };
  }

  async #keep(
    { path, title, turnId }: { path: string; title: string | null; turnId: string },
    signal: AbortSignal,
  ) {
    const wanted = isAbsolute(path) ? path : join(this.#options.directory(), path);
    const place = await this.#files.find(wanted).catch((error: unknown) => {
      if (error instanceof WorkspaceError && error.problem === 'not_allowed') {
        const outputs = join(this.#options.workdir, OUTPUTS_DIRECTORY);
        throw new WorkspaceError('not_allowed', `this file cannot be kept; copy it to ${outputs} first`);
      }
      throw error;
    });
    // The control plane knows how much it takes.
    return this.#artifacts.keep(place, { turnId, title, maxBytes: MAX_ARTIFACT_BYTES }, signal);
  }

  /** At the end of a turn: keeps what is new, and tells how the repositories are now. */
  async afterTurn(
    turnId: string,
    maxArtifactBytes: number | null,
    limitMs: number,
  ): Promise<WorkspaceOverview | undefined> {
    this.#files.forget();
    const signal = AbortSignal.timeout(limitMs);
    if (maxArtifactBytes !== null) await this.#artifacts.collect(turnId, maxArtifactBytes, signal);
    try {
      return this.#options.redactor.value(await this.#history.overview(signal));
    } catch (error) {
      this.#options.log.warn({ err: error }, 'could not tell how the repositories are');
      return undefined;
    }
  }

  #refusal(error: unknown, signal: AbortSignal, kind: string): WorkspaceOutcome {
    const refuse = (problem: WorkspaceError['problem'], text: string): WorkspaceOutcome => ({
      ok: false,
      problem,
      error: this.#options.redactor.text(text).slice(0, 1_000),
    });
    if (error instanceof WorkspaceError) return refuse(error.problem, error.message);
    if (signal.aborted) return refuse('timed_out', 'the machine took too long to answer');
    this.#options.log.warn({ err: error, kind }, 'could not answer about the workspace');
    if (error instanceof GitError && ['unreachable', 'no_access'].includes(error.problem)) {
      return refuse('unreachable', 'the git host did not give the old version of a file');
    }
    if (error instanceof GitError && error.problem === 'git_missing') {
      return refuse('failed', 'git is not installed on the machine');
    }
    return refuse('failed', 'the machine could not answer');
  }
}
