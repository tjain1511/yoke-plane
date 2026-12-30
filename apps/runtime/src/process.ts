import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import type { ProcessStart } from '@yoke/contracts';
import { serveSftp } from './sftp.ts';
import { openTerminal, shellCommand, shellEnv, shellPath } from './terminal.ts';

export interface ProcessEnd {
  code: number | null;
  signal: string | null;
}
export interface RunningProcess {
  input: Writable;
  stdout: Readable;
  stderr?: Readable;
  resize?: (cols: number, rows: number) => void;
  eof: () => void;
  ended: Promise<ProcessEnd>;
  /** Hangs up. */
  close: () => Promise<void>;
}

const HANG_UP_GRACE_MS = 2_000;
const END_OF_INPUT = '\x04';

/** Runs what somebody asks for over SSH, as an SSH server on this machine would (ADR 0039). */
export async function openProcess(
  start: ProcessStart,
  cwd: string,
  extraEnv?: Record<string, string>,
): Promise<RunningProcess> {
  if (start.subsystem === 'sftp') return sftp(cwd);
  if (start.pty) {
    const { cols, rows, term } = start.pty;
    const terminal = await openTerminal(
      cwd,
      { cols, rows },
      { command: start.command, extraEnv, ...(/^[\w.+-]+$/.test(term) && { term }) },
    );
    const { input, output, resize, ended, close } = terminal;
    return { input, stdout: output, resize, ended, close, eof: () => input.write(END_OF_INPUT) };
  }
  return run(start.command, cwd, extraEnv);
}

async function run(
  command: string | null,
  cwd: string,
  extraEnv?: Record<string, string>,
): Promise<RunningProcess> {
  const shell = shellPath();
  const env = { ...shellEnv(shell), ...extraEnv };
  // Without a command, a script comes through its input: a login shell, as for a person.
  const [program, args] =
    command === null ? ['/bin/sh', ['-c', shellCommand(shell, env.PATH, '')]] : [shell, ['-c', command]];
  const child = spawn(program, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  const { stdin, stdout, stderr, pid } = child;
  // Writing to a process that just ended is no problem.
  stdin.on('error', () => undefined);
  const ended = new Promise<ProcessEnd>((resolve) => {
    child.once('exit', (code, signal) => {
      resolve({ code, signal: signal?.replace(/^SIG/, '') ?? null });
    });
  });
  await once(child, 'spawn');
  return {
    input: stdin,
    stdout,
    stderr,
    ended,
    eof: () => stdin.end(),
    close: async () => {
      stdin.destroy();
      if (child.exitCode === null && child.signalCode === null) {
        // Its children too. What was started with `nohup` stays, such as the server of an editor.
        kill(pid === undefined ? undefined : -pid, 'SIGHUP');
        const limit = setTimeout(() => {
          kill(pid, 'SIGKILL');
        }, HANG_UP_GRACE_MS);
        await ended;
        clearTimeout(limit);
      }
      stdout.destroy();
      stderr.destroy();
    },
  };
}

function kill(pid: number | undefined, signal: 'SIGHUP' | 'SIGKILL'): void {
  if (pid === undefined) return;
  try {
    process.kill(pid, signal);
  } catch {
    // Gone already.
  }
}

function sftp(cwd: string): RunningProcess {
  const input = new PassThrough();
  const stdout = new PassThrough();
  const ended = serveSftp({ input, output: stdout }, cwd).then(
    () => ({ code: 0, signal: null }),
    () => ({ code: 1, signal: null }),
  );
  void ended.then(() => stdout.end());
  return {
    input,
    stdout,
    ended,
    eof: () => input.end(),
    close: async () => {
      input.destroy();
      stdout.destroy();
      await ended;
    },
  };
}
