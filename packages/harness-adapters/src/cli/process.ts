import { spawn, type ChildProcess } from 'node:child_process';
import { readJsonLines, type JsonObject } from './json-lines.ts';

/** The CLIs that run now. What they start is the agent's work, and they are not. */
const running = new Set<number>();
export const isHarnessProcess = (pid: number): boolean => running.has(pid);

const STDERR_TAIL_CHARS = 16 * 1024;

export interface CliExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Set when the program could not be started at all. */
  startError?: NodeJS.ErrnoException;
}

export interface CliCommand {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
}

/** One vendor CLI process. It leads its own process group, so its helpers can be stopped with it. */
export class CliProcess {
  readonly exited: Promise<CliExit>;
  readonly #child: ChildProcess;
  #stderr = '';
  #running = true;

  constructor({ command, args, cwd, env }: CliCommand) {
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.#child = child;
    const { pid } = child;
    if (pid !== undefined) running.add(pid);
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.#stderr = (this.#stderr + chunk).slice(-STDERR_TAIL_CHARS);
    });
    // Writing to a process that has just ended is not an error of the turn; its exit is.
    child.stdin.on('error', () => undefined);
    this.exited = new Promise((resolve) => {
      const settle = (exit: CliExit) => {
        this.#running = false;
        if (pid !== undefined) running.delete(pid);
        resolve(exit);
      };
      child.once('error', (startError) => {
        if (child.pid === undefined) settle({ code: null, signal: null, startError });
      });
      child.once('exit', (code, signal) => {
        settle({ code, signal });
      });
    });
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }

  /** The end of what the CLI wrote to stderr. May contain secrets: redact before use. */
  get stderr(): string {
    return this.#stderr;
  }

  async *messages(): AsyncGenerator<JsonObject> {
    const { stdout } = this.#child;
    if (!stdout) return;
    try {
      yield* readJsonLines(stdout);
    } catch (error) {
      // `stop` closes the stream while it is being read.
      if (!stdout.destroyed) throw error;
    }
  }

  send(message: JsonObject): void {
    if (this.#child.stdin?.writable) this.#child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  endInput(): void {
    this.#child.stdin?.end();
  }

  /** Signals the CLI only, not its helpers. */
  signal(signal: NodeJS.Signals): void {
    if (this.#running) this.#child.kill(signal);
  }

  /** Closes the input, then insists: SIGTERM after `exitGraceMs`, SIGKILL after `killGraceMs` more. */
  async stop(exitGraceMs: number, killGraceMs: number): Promise<void> {
    this.endInput();
    if (!(await this.#exitsWithin(exitGraceMs))) {
      this.#signalGroup('SIGTERM');
      await this.#exitsWithin(killGraceMs);
    }
    // Also ends helpers that outlived the CLI.
    this.#signalGroup('SIGKILL');
    await this.exited;
    this.#child.stdout?.destroy();
    this.#child.stderr?.destroy();
  }

  async #exitsWithin(ms: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(resolve, ms, false);
    });
    const done = await Promise.race([this.exited.then(() => true), timeout]);
    clearTimeout(timer);
    return done;
  }

  #signalGroup(signal: NodeJS.Signals): void {
    if (this.#child.pid === undefined) return;
    try {
      process.kill(-this.#child.pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }
}
