import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { type Readable, Transform, type Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

export interface Terminal {
  input: Writable;
  /** Ends when the shell does. */
  output: Readable;
  resize: (cols: number, rows: number) => void;
  /** Resolves when the shell has ended, with its exit code. */
  ended: Promise<{ code: number | null; signal: string | null }>;
  /** Ends the shell and everything it started, and resolves when they are gone. */
  close: () => Promise<void>;
}

const START_LIMIT_MS = 5_000;
/** For shells that never edit a line themselves, and profiles that ask something. */
const PROMPT_LIMIT_MS = 2_000;
// eslint-disable-next-line no-control-regex
const CURSOR_ANSWER = /\x1b\[\d+;\d+R/;
const AFTER_ANSWER_MS = 100;
/** What programs in the terminal get after the hang-up, to save their work. */
const HANG_UP_GRACE_MS = 300;

export const shellPath = (): string =>
  ['/bin/bash', '/usr/bin/bash'].find((path) => existsSync(path)) ?? '/bin/sh';

function currentUser(): { name: string; home: string } {
  try {
    const { username, homedir } = userInfo();
    return { name: username, home: homedir };
  } catch {
    // A user that only has a number.
    return { name: String(process.getuid?.() ?? 0), home: '/' };
  }
}

/**
 * The environment of a shell, made from nothing: what the runtime was started with, and what turns get,
 * is not for people at a terminal.
 */
export function shellEnv(
  shell = shellPath(),
  term = 'xterm-256color',
): Record<string, string> & { PATH: string } {
  const user = currentUser();
  return {
    PATH: process.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env['HOME'] ?? user.home,
    USER: user.name,
    LOGNAME: user.name,
    SHELL: shell,
    LANG: 'C.UTF-8',
    TERM: term,
    COLORTERM: 'truecolor',
  };
}

/** For `sh`, whatever is in it. */
const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * A login shell takes its PATH from the profile of the image, which knows neither Node nor the harness CLIs
 * of this machine. So it only reads the profile, puts what is missing in front, and becomes the shell of the
 * person, or runs `command` with it. Nothing but the PATH is taken from the runtime.
 */
export function shellCommand(shell: string, path: string, options: string): string {
  const setUp = [
    'add=',
    `for dir in ${path.split(':').filter(Boolean).map(quote).join(' ')}`,
    'do case ":$add$PATH:" in *":$dir:"*) ;; *) add="$add$dir:" ;; esac',
    'done',
    'PATH="$add$PATH"',
    'export PATH',
    'unset add dir',
    `exec ${shell} ${options}`,
  ].join('; ');
  return `exec ${shell} -l -c ${quote(setUp)}`;
}

/**
 * Opens a shell with the settings of a login on a pseudo-terminal in `cwd`. Node cannot make one by itself,
 * and a native module would need a build for each machine image, while `script` and `stty` are part of all of
 * them (ADR 0018). `script` holds the terminal and dies with the runtime, which hangs the shell up.
 */
export async function openTerminal(
  cwd: string,
  size = { cols: 80, rows: 24 },
  {
    command = null,
    term,
    extraEnv = {},
  }: { command?: string | null; term?: string; extraEnv?: Record<string, string> | undefined } = {},
): Promise<Terminal> {
  const shell = shellPath();
  const env = { ...shellEnv(shell, term), ...extraEnv };
  // Says on descriptor 3 which process and terminal it is, then becomes the shell.
  const start = [
    `stty sane rows ${String(size.rows)} cols ${String(size.cols)}`,
    'echo "$$ $(tty)" >&3',
    'exec 3>&-',
    shellCommand(shell, env.PATH, command === null ? '-i' : `-c ${quote(command)}`),
  ].join('; ');
  const helper = spawn('script', ['-qefc', start, '/dev/null'], {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
  });
  const { stdin, stdout } = helper;
  if (!stdin || !stdout) throw new Error('script has no pipes');
  // Writing to a shell that just ended is no problem.
  stdin.on('error', () => undefined);
  const ended = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    helper.once('exit', (code, name) => {
      resolve({ code, signal: name?.replace(/^SIG/, '') ?? null });
    });
  });
  try {
    const { sessionId, device } = await startedShell(helper);
    return {
      input: command === null ? inputFrom(stdin, whenItReads(device, env), shell === '/bin/sh') : stdin,
      output: stdout,
      resize: resizer(device, env),
      ended,
      close: async () => {
        await endSession(sessionId);
        await endHelper(helper);
      },
    };
  } catch (error) {
    helper.kill('SIGKILL');
    throw error;
  }
}

function startedShell(helper: ChildProcess): Promise<{ sessionId: number; device: string }> {
  let limit: NodeJS.Timeout | undefined;
  return new Promise<{ sessionId: number; device: string }>((resolve, reject) => {
    limit = setTimeout(() => {
      reject(new Error('script did not open a terminal in time'));
    }, START_LIMIT_MS);
    helper.once('error', reject);
    helper.once('exit', () => {
      reject(new Error('script ended without a terminal'));
    });
    let text = '';
    // `script` keeps the descriptor open, so the line and not the end of the stream counts.
    (helper.stdio[3] as Readable).on('data', (chunk) => {
      text += String(chunk);
      const [, id, device] = /^(\d+) (\/dev\/\S+)\n/.exec(text) ?? [];
      if (id === undefined || device === undefined) return;
      resolve({ sessionId: Number(id), device });
    });
  }).finally(() => {
    clearTimeout(limit);
  });
}

/**
 * Keeps what is written until `ready`. The shell of BusyBox asks the terminal where the cursor is. When the
 * window changes before the answer, it takes ten keys that follow the answer for a part of it, and drops them.
 * It waits 50 ms for each, so the keys wait a little longer.
 */
function inputFrom(stdin: Writable, ready: Promise<void>, isSimple: boolean): Writable {
  const input = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      void ready.then(() => {
        const answer = isSimple ? CURSOR_ANSWER.exec(chunk.toString('latin1')) : null;
        if (!answer) {
          done(null, chunk);
          return;
        }
        const end = answer.index + answer[0].length;
        this.push(chunk.subarray(0, end));
        setTimeout(() => {
          done(null, chunk.subarray(end));
        }, AFTER_ANSWER_MS);
      });
    },
  });
  input.pipe(stdin);
  return input;
}

/**
 * Resolves when the shell edits a line. The kernel shows what was typed before that, and then the shell
 * shows it again behind its prompt. A shell that edits lines takes the terminal out of the mode for this.
 */
async function whenItReads(device: string, env: Record<string, string>): Promise<void> {
  const deadline = performance.now() + PROMPT_LIMIT_MS;
  while (performance.now() < deadline) {
    const stty = spawn('stty', ['-F', device, '-a'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    let modes = '';
    stty.stdout.on('data', (chunk) => (modes += String(chunk)));
    const code = await new Promise<number | null>((resolve) => {
      stty.once('error', () => {
        resolve(null);
      });
      stty.once('close', resolve);
    });
    // Without an answer there is no terminal any more.
    if (code !== 0 || modes.includes('-icanon')) return;
    await sleep(20);
  }
}

/** One change at a time. Of those that arrive meanwhile only the last one matters. */
function resizer(device: string, env: Record<string, string>): Terminal['resize'] {
  let next: { cols: number; rows: number } | undefined;
  let busy = false;
  const run = () => {
    if (!next || busy) return;
    const { cols, rows } = next;
    next = undefined;
    busy = true;
    const child = spawn('stty', ['-F', device, 'rows', String(rows), 'cols', String(cols)], {
      env,
      stdio: 'ignore',
    });
    const done = () => {
      busy = false;
      run();
    };
    child.once('error', done);
    child.once('exit', done);
  };
  return (cols, rows) => {
    next = { cols, rows };
    run();
  };
}

/** The processes of a terminal, by the session that its shell leads. */
function processesOf(sessionId: number): number[] {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((name) => {
      try {
        const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
        // The name of the program, in brackets, may contain anything.
        const [state, , , session] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        return Number(session) === sessionId && state !== 'Z' ? [Number(name)] : [];
      } catch {
        return [];
      }
    });
}

function signal(pids: readonly number[], name: 'SIGHUP' | 'SIGCONT' | 'SIGKILL'): void {
  for (const pid of pids) {
    try {
      process.kill(pid, name);
    } catch {
      // Gone already.
    }
  }
}

/** Like closing a terminal window, and then for certain. */
async function endSession(sessionId: number): Promise<void> {
  const pids = processesOf(sessionId);
  signal(pids, 'SIGHUP');
  // A stopped job handles the signal only after it continues.
  signal(pids, 'SIGCONT');
  const deadline = performance.now() + HANG_UP_GRACE_MS;
  while (processesOf(sessionId).length > 0 && performance.now() < deadline) await sleep(20);
  for (let round = 0; round < 100; round++) {
    const left = processesOf(sessionId);
    if (left.length === 0) return;
    signal(left, 'SIGKILL');
    await sleep(20);
  }
}

async function endHelper(helper: ChildProcess): Promise<void> {
  if (helper.exitCode !== null || helper.signalCode !== null) return;
  const exited = once(helper, 'exit');
  helper.kill('SIGKILL');
  await exited;
}

/** Whether this machine can offer terminals, found out by opening one and resizing it. */
export async function terminalsWork(cwd: string): Promise<boolean> {
  let terminal: Terminal | undefined;
  const limit = AbortSignal.timeout(START_LIMIT_MS);
  try {
    terminal = await openTerminal(cwd);
    const { input, output, resize } = terminal;
    let text = '';
    output.on('data', (chunk) => {
      text += String(chunk);
    });
    resize(101, 31);
    while (!/31 101\s/.test(text)) {
      input.write('stty size\r');
      await sleep(100, undefined, { signal: limit });
    }
    return true;
  } catch {
    return false;
  } finally {
    await terminal?.close();
  }
}
