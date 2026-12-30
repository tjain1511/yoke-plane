import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { type LineServer, openLineServer, quoted } from './line-server.ts';

/** How a command ended. `other`: it is not one of ours, so the program of that name gets it, if there is one. */
export type CommandResult = { code: number; stdout: string; stderr: string } | { other: true; hint: string };

export interface CommandCall {
  command: string;
  args: string[];
  cwd: string;
  /** What was piped in, when an argument asked for it. */
  stdin: string | null;
}

const Call = z.object({
  command: z.string().max(100),
  args: z.array(z.string()).max(200),
  cwd: z.string(),
  stdin: z.string().nullable(),
});
/** The description of a pull request, with room for JSON. */
const MAX_CALL = 512 * 1024;

/**
 * What the agent runs. It holds nothing and decides nothing: it passes the arguments on to the runtime,
 * and whatever is not for the platform to the program of the same name further down the PATH.
 */
const PROGRAM = `import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const [command, ...args] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const wantsInput = args.some((arg, at) =>
  /^(-F-|--body-file=-|--description-file=-)$/.test(arg) ||
  (arg === '-' && /^(-F|--body-file|--description-file)$/.test(args[at - 1] ?? '')));
const stdin = wantsInput ? readFileSync(0, 'utf8') : null;
const original = () => {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!directory || resolve(directory) === join(here, 'bin')) continue;
    const path = join(directory, command);
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch {
      // Not there.
    }
  }
};
const passOn = (hint) => {
  const path = original();
  if (path === undefined) {
    process.stderr.write(hint + '\\n');
    process.exit(1);
  }
  const done = spawnSync(path, args, stdin === null ? { stdio: 'inherit' } : { stdio: ['pipe', 'inherit', 'inherit'], input: stdin });
  process.exit(done.status ?? 1);
};
// Somebody gave the session a token of its own for the real program.
if (['GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN'].some((name) => process.env[name]) && original()) passOn('');
let address = '';
try {
  address = readFileSync(join(here, 'command-address'), 'utf8');
} catch {
  passOn(command + ': the runtime of this session is not running');
}
const socket = connect(address);
let answer = '';
socket.setEncoding('utf8');
socket.on('error', () => passOn(command + ': the runtime of this session cannot be reached'));
socket.on('connect', () => socket.write(JSON.stringify({ command, args, cwd: process.cwd(), stdin }) + '\\n'));
socket.on('data', (text) => (answer += text));
socket.on('end', () => {
  let result;
  try {
    result = JSON.parse(answer);
  } catch {
    process.stderr.write(command + ': the runtime of this session did not answer\\n');
    process.exit(1);
  }
  if (result.other) passOn(result.hint);
  process.stderr.write(result.stderr);
  process.stdout.write(result.stdout, () => process.exit(result.code));
});
`;

/**
 * Commands of the platform for the agent, under names that it knows. They are in a directory of their own
 * that goes in front of its PATH.
 */
export class AgentCommands {
  readonly path: string;
  readonly #directory: string;
  readonly #run: (call: CommandCall) => Promise<CommandResult>;
  #opening: Promise<LineServer> | undefined;

  /** `run` never rejects. */
  constructor(directory: string, run: (call: CommandCall) => Promise<CommandResult>) {
    this.#directory = directory;
    this.#run = run;
    this.path = join(directory, 'bin');
  }

  /** Makes a command of this name. Safe to repeat. */
  async offer(command: string): Promise<void> {
    this.#opening ??= this.#open();
    this.#opening.catch(() => (this.#opening = undefined));
    await this.#opening;
    const file = join(this.path, command);
    const program = quoted(join(this.#directory, 'command.mjs'));
    // The harness may have no Node in its PATH.
    const script = `#!/bin/sh\nexec ${quoted(process.execPath)} ${program} ${quoted(command)} "$@"\n`;
    await writeFile(file, script);
    await chmod(file, 0o700);
  }

  async close(): Promise<void> {
    await (await this.#opening?.catch(() => undefined))?.close();
  }

  async #open(): Promise<LineServer> {
    await mkdir(this.path, { recursive: true, mode: 0o700 });
    const server = await openLineServer((line) => this.#answer(line), MAX_CALL);
    await writeFile(join(this.#directory, 'command.mjs'), PROGRAM, { mode: 0o600 });
    await writeFile(join(this.#directory, 'command-address'), server.address, { mode: 0o600 });
    return server;
  }

  #answer(line: string): Promise<CommandResult> {
    try {
      return this.#run(Call.parse(JSON.parse(line)));
    } catch {
      return Promise.resolve({ code: 1, stdout: '', stderr: 'the call is not valid\n' });
    }
  }
}
