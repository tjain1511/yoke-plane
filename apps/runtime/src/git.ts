import { spawn } from 'node:child_process';
import type { GitCloneProblem } from '@yoke/contracts';
import { cleanEnv } from '@yoke/harness-adapters';

/** Git did not do what it was asked for. The message is for the log. */
export class GitError extends Error {
  override readonly name = 'GitError';
  readonly problem: GitCloneProblem;
  /** What git, or a program that it started, printed last about it. */
  readonly output: string;
  constructor(problem: GitCloneProblem, message: string, output = '') {
    super(message);
    this.problem = problem;
    this.output = output;
  }
}

const MAX_OUTPUT = 64 * 1024;
const KILL_GRACE_MS = 2_000;

// What git and curl say in English. The first that fits counts.
const PROBLEMS: readonly [RegExp, GitCloneProblem][] = [
  [/repository .*not found|returned error: 40[134]|Authentication failed/i, 'no_access'],
  [/could not read (?:Username|Password)|terminal prompts disabled/i, 'no_access'],
  [/couldn't find remote ref|not our ref/i, 'ref_not_found'],
  [/unable to access|could not resolve|connect to|timed out|early EOF|hung up|RPC failed/i, 'unreachable'],
];

/** As in `Receiving objects:  45% (45/100)`, and what a host says before that. */
const PROGRESS = /^(?:remote: )?[A-Z][a-z ]+: +\d+(?:%|, done)|^remote: Total |^Cloning into /;

const problemOf = (text: string): GitCloneProblem =>
  PROBLEMS.find(([pattern]) => pattern.test(text))?.[1] ?? 'failed';

export interface GitOptions {
  signal?: AbortSignal | undefined;
  /** In characters. The rest of the output is dropped. */
  maxOutput?: number;
  env?: Record<string, string>;
  /** Gets each line in which git says how far it is. They are left out of what a failure says. */
  onProgress?: ((line: string) => void) | undefined;
  /** Exit codes that are an answer too, such as 1 for "there are differences". */
  alsoOk?: readonly number[];
  /** Each character of the output is one byte, and the last line break stays. For what may not be text. */
  raw?: boolean;
}

/**
 * Runs git and returns what it printed, without the last line break. It gets nothing of the runtime's
 * environment, never asks anybody, and ends with everything it started when `signal` aborts.
 */
export async function git(
  cwd: string,
  args: readonly string[],
  { signal, maxOutput = MAX_OUTPUT, env = {}, alsoOk = [], onProgress, raw = false }: GitOptions = {},
): Promise<string> {
  signal?.throwIfAborted();
  const child = spawn('git', args, {
    cwd,
    // A group of its own: git starts other programs for the network.
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: cleanEnv(process.env, {
      LANG: 'C',
      LC_ALL: 'C',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      ...env,
    }),
  });
  const kill = (name: NodeJS.Signals) => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, name);
    } catch {
      // Gone already.
    }
  };
  let force: NodeJS.Timeout | undefined;
  const abort = () => {
    kill('SIGTERM');
    force = setTimeout(kill, KILL_GRACE_MS, 'SIGKILL');
  };
  signal?.addEventListener('abort', abort, { once: true });
  let output = '';
  let errors = '';
  let rest = '';
  /** What of it is not about progress. Its lines end with a carriage return, to be written over. */
  const words = (text: string) => {
    const lines = (rest + text).split(/(?<=[\r\n])/);
    rest = /[\r\n]$/.test(lines.at(-1) ?? '') ? '' : (lines.pop() ?? '');
    return lines
      .filter((line) => {
        if (!PROGRESS.test(line)) return true;
        onProgress?.(line.trim());
        return false;
      })
      .join('');
  };
  child.stdout.setEncoding(raw ? 'latin1' : 'utf8').on('data', (text: string) => {
    if (output.length < maxOutput) output = (output + text).slice(0, maxOutput);
  });
  // The reason comes last.
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    errors = (errors + (onProgress ? words(text) : text)).slice(-MAX_OUTPUT);
  });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    signal?.throwIfAborted();
    if (code === 0 || (code !== null && alsoOk.includes(code))) {
      return raw ? output : output.replace(/\n$/, '');
    }
    errors += rest;
    const said = errors.trim().slice(-2_000);
    const command = args.find((arg) => /^[a-z-]+$/.test(arg) && !arg.startsWith('-')) ?? '';
    throw new GitError(problemOf(errors), `git ${command} failed: ${said}`, said);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new GitError('git_missing', 'git is not installed');
    }
    throw error;
  } finally {
    clearTimeout(force);
    signal?.removeEventListener('abort', abort);
  }
}
