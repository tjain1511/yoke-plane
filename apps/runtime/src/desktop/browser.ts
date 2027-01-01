import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { readFile, readlink, rm, statfs } from 'node:fs/promises';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { AccessPort } from '@yoke/contracts';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { SharedBrowser, WAIT_MS } from './shared-browser.ts';

/**
 * What the commands on the machine ask, as one line of JSON. `use`: a command of the agent. `open`: a link, or
 * the browser itself, for a person, which waits for nobody. `ask`: the agent needs a person.
 */
const Request = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('use') }),
  z.object({ kind: z.literal('open'), text: z.string().max(65_536) }),
  z.object({ kind: z.literal('ask'), text: z.string().trim().min(1).max(4_096) }),
]);
type Request = z.infer<typeof Request>;
const MAX_REQUEST = 200_000;
/** On a small machine right after the installation, with the harness at work, it can take 20 seconds. */
const START_MS = 60_000;
/** For a browser that takes a link, and for one that writes what it has. */
const HAND_OVER_MS = 20_000;
const QUIT_MS = 5_000;
/** Without a turn, the tool of the agent lets go of the browser this long after its last command (ADR 0049). */
const IDLE_MS = 60_000;
const IDLE_CHECKS = 12;

/** What the installer left, as one line: `ready <kind> <program>`. Machines from before have `ready` alone. */
interface Program {
  kind: 'chromium' | 'firefox';
  path: string;
}
interface Running {
  program: Program;
  child: ChildProcess;
  env: Record<string, string>;
  /** Where the agent's tool attaches, on this machine only. Undefined: nothing can attach. */
  port: number | undefined;
  /** The address for asking Chromium itself to close. */
  control?: string;
}

/**
 * The one visible browser of a machine. People and the agent use the same windows and the same profile
 * (ADR 0049). Callers can ask for it, and never supply flags or an environment.
 */
export class SessionBrowser {
  #socket?: Server;
  /** One change at a time: there is never a second browser. */
  #work: Promise<unknown> = Promise.resolve();
  #running: Running | undefined;
  #preparing: Promise<Program & { env: Record<string, string> }> | undefined;
  #closed = false;
  #mayUse = true;
  #detaching: NodeJS.Timeout | undefined;
  #turnRuns = false;
  #resting: NodeJS.Timeout | undefined;
  #usedAt = 0;

  readonly shared: SharedBrowser;
  readonly #waitMs: number;
  readonly #detach: () => void;
  readonly #idle: { ms: number; isBusy: () => boolean };

  constructor(waitMs = WAIT_MS, detach = detachController, idle = { ms: IDLE_MS, isBusy: hasCommand }) {
    this.#idle = idle;
    this.shared = new SharedBrowser(waitMs);
    this.#waitMs = waitMs;
    this.#detach = () => {
      // The older browser opens the links of programs through the same process, also for a person.
      if (this.#running?.program.kind !== 'firefox') detach();
    };
    let was = this.shared.state;
    this.shared.onChange(() => {
      const { driving, held } = this.shared.state;
      // Nothing of the agent stays attached to a browser that it does not use.
      if (was.driving && !driving) this.#detach();
      if (held !== was.held) this.#keepDetached(held);
      was = this.shared.state;
      this.#withoutPort();
    });
  }

  get port(): number | undefined {
    return this.#running?.port;
  }

  /** Whether the agent may use it. People always may. Without the agent nothing needs to attach. */
  set agentMayUse(may: boolean) {
    this.#mayUse = may;
    this.#withoutPort();
  }

  /** The agent may look at a page again after minutes, so within a turn its tool stays attached. */
  turnStarted(): void {
    this.#turnRuns = true;
    clearInterval(this.#resting);
  }

  turnEnded(): void {
    this.#turnRuns = false;
    this.shared.forget();
  }

  async listen(directory: string, desktop: () => Promise<Record<string, string>>): Promise<void> {
    const address = join(directory, 'user/browser.sock');
    await rm(address, { force: true });
    const prepare = () => {
      this.#preparing ??= this.#prepare(directory, desktop).finally(() => {
        this.#preparing = undefined;
      });
      return this.#preparing;
    };
    const server = createServer((client) => {
      client.on('error', () => client.destroy());
      requestOf(client)
        .then((request) => this.#answer(request, prepare))
        .then(
          (answer) => client.end(answer),
          () => client.end(),
        );
    });
    this.#socket = server;
    server.listen(address);
    await once(server, 'listening');
  }

  /** The port, or why there is none: `off`, `held`, `starting`, and `done` or `opened` for people. */
  async #answer(
    request: Request,
    prepare: () => Promise<Program & { env: Record<string, string> }>,
  ): Promise<string> {
    if (request.kind === 'open') {
      // Said at once: the first link may have to wait for the installation.
      if (request.text !== '') this.shared.opened(request.text);
      const { env, ...program } = await prepare();
      const { port } = await this.#serially(() => this.#open(program, env, webAddress(request.text)));
      // The older browser opens links through the tool.
      return program.kind === 'firefox' && port !== undefined ? String(port) : 'opened';
    }
    if (!this.#mayUse) return 'off';
    const ready = async () => {
      const { env, ...program } = await prepare();
      return this.#serially(async () => {
        // It was started while the agent was not allowed to use it.
        if (this.#running && this.#running.port === undefined) await this.#quit();
        return String((await this.#open(program, env)).port);
      });
    };
    if (request.kind === 'ask') {
      // So that whoever opens the desktop finds it there.
      ready().catch(() => undefined);
      return (await this.shared.ask(request.text)) === 'free' ? 'done' : 'held';
    }
    const since = performance.now();
    if ((await this.shared.free()) === 'held') return 'held';
    const port = await this.#soon(ready(), this.#waitMs - (performance.now() - since));
    if (port === 'starting') return port;
    // Somebody can have taken it meanwhile.
    if (!this.shared.drive()) return 'held';
    this.#restLater();
    return port;
  }

  /** Somebody typed this command in a terminal. No end of a turn follows that would detach the tool. */
  #restLater(): void {
    this.#usedAt = performance.now();
    clearInterval(this.#resting);
    if (this.#turnRuns) return;
    const { ms, isBusy } = this.#idle;
    this.#resting = setInterval(() => {
      if (isBusy()) this.#usedAt = performance.now();
      if (this.shared.state.driving && performance.now() - this.#usedAt < ms) return;
      clearInterval(this.#resting);
      this.shared.rest();
    }, ms / IDLE_CHECKS);
    this.#resting.unref();
  }

  /** An installation can take minutes. It goes on, and the next command finds more of it done. */
  async #soon(port: Promise<string>, waitMs: number): Promise<string> {
    const limit = new AbortController();
    const late = sleep(Math.max(0, waitMs), 'starting', { signal: limit.signal });
    try {
      return await Promise.race([port, late]);
    } finally {
      late.catch(() => undefined);
      port.catch(() => undefined);
      limit.abort();
    }
  }

  #serially<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#work.then(work);
    this.#work = done.catch(() => undefined);
    return done;
  }

  async #prepare(directory: string, desktop: () => Promise<Record<string, string>>) {
    const env = await desktop();
    const deadline = performance.now() + 300_000;
    while (!this.#closed && performance.now() < deadline) {
      const line = await readFile(join(directory, 'browser'), 'utf8').catch(() => '');
      const [state, kind, path] = line.trim().split(' ');
      if (state === 'failed') break;
      if (state === 'ready') {
        const program: Program =
          kind === 'chromium' && path ? { kind, path } : { kind: 'firefox', path: 'firefox' };
        return { ...program, env };
      }
      await sleep(250);
    }
    throw new Error('browser installation unavailable');
  }

  /** The browser that is there, or a new one, with one more tab where there is an address. */
  async #open(program: Program, env: Record<string, string>, url?: string): Promise<Running> {
    // Firefox takes no links from outside here. Without its port it has to start again with the link.
    if (url && this.#running?.program.kind === 'firefox' && !this.#running.port) await this.#quit();
    const running = this.#running;
    if (!running) {
      if (this.#closed) throw new Error('the desktop is closed');
      return program.kind === 'firefox'
        ? this.#startFirefox(program, env, url)
        : this.#startChromium(program, env, url);
    }
    if (url && running.program.kind === 'chromium') {
      // Chromium hands the address to the process that has the profile, and leaves.
      const messenger = spawn(program.path, [profileFlag(env), url], { env, stdio: 'ignore' });
      const limit = setTimeout(() => messenger.kill(), HAND_OVER_MS);
      try {
        const [code] = (await once(messenger, 'exit')) as [number | null];
        if (code !== 0) throw new Error('the browser did not take the link');
      } finally {
        clearTimeout(limit);
      }
    }
    return running;
  }

  async #startChromium(program: Program, env: Record<string, string>, url?: string): Promise<Running> {
    await clearProfile(profileOf(env));
    // Chosen here and not by Chromium. With `0` it tells every page that it is automated, also while nobody
    // is attached, and people could not sign in (ADR 0049).
    const port = this.#mayUse ? await freePort() : undefined;
    const args = [
      profileFlag(env),
      ...['--no-first-run', '--no-default-browser-check'],
      // The tabs of before come back without a question, whatever ended it.
      '--restore-last-session',
      ...((await hasSmallSharedMemory()) ? ['--disable-dev-shm-usage'] : []),
      ...(port === undefined ? [] : [`--remote-debugging-port=${String(port)}`]),
      ...(url ? [url] : []),
    ];
    const running = this.#spawn(program, args, env, port);
    try {
      if (port === undefined) await lockOf(profileOf(env), running.child);
      else {
        const line = new RegExp(`^DevTools listening on (ws://127\\.0\\.0\\.1:${String(port)}/\\S+)$`);
        running.control = await said(running.child, line);
      }
      return running;
    } catch (error) {
      running.child.kill();
      throw error;
    }
  }

  /** Machines that were made with it keep it, with its profile. It always says that it is automated. */
  async #startFirefox(program: Program, env: Record<string, string>, url?: string): Promise<Running> {
    if (!this.#mayUse) return this.#spawn(program, [url ?? 'about:blank'], env, undefined);
    const running = this.#spawn(program, ['--remote-debugging-port', '0', 'about:blank'], env, undefined);
    try {
      const port = await said(running.child, /^WebDriver BiDi listening on ws:\/\/127\.0\.0\.1:(\d+)$/);
      running.port = AccessPort.parse(Number(port));
      return running;
    } catch (error) {
      running.child.kill();
      throw error;
    }
  }

  #spawn(program: Program, args: string[], env: Record<string, string>, port: number | undefined): Running {
    const child = spawn(program.path, args, {
      ...{ env, cwd: env['HOME'], stdio: ['ignore', 'ignore', 'pipe'] },
    });
    const running: Running = { program, child, env, port };
    // Known before it listens, so that the port is never taken for one of the person's.
    this.#running = running;
    const over = () => {
      if (this.#running === running) this.#running = undefined;
    };
    // Not `close`: programs that the browser started can hold its output open after it has ended.
    child.once('exit', over);
    child.once('error', over);
    return running;
  }

  /** Lets it write its cookies. Chromium does that when it is asked, and not at a signal. */
  async #quit(): Promise<void> {
    const running = this.#running;
    if (!running) return;
    const { child, control } = running;
    const exited = once(child, 'exit');
    if (control === undefined) child.kill();
    else askToClose(control, () => child.kill());
    const killer = setTimeout(() => child.kill('SIGKILL'), QUIT_MS);
    await exited.catch(() => undefined);
    clearTimeout(killer);
  }

  /** Where the agent may not use the browser, nothing listens. The tabs of Chromium come back. */
  #withoutPort(): void {
    const isWanted = () => !this.#mayUse && !this.shared.state.held && this.#running?.port !== undefined;
    if (!isWanted()) return;
    this.#serially(async () => {
      const running = this.#running;
      if (!running || !isWanted()) return;
      await this.#quit();
      await this.#open(running.program, running.env);
    }).catch(() => undefined);
  }

  /** A command that got its answer just before a person took the browser may still be about to attach. */
  #keepDetached(held: boolean): void {
    clearInterval(this.#detaching);
    if (!held) return;
    this.#detach();
    this.#detaching = setInterval(this.#detach, 1_000);
    this.#detaching.unref();
  }

  /** The display is gone, and the browser with it. */
  stop(): void {
    this.#running?.child.kill();
    this.#running = undefined;
  }

  async close(): Promise<void> {
    this.#closed = true;
    clearInterval(this.#detaching);
    clearInterval(this.#resting);
    this.#socket?.close();
    await this.#quit();
  }
}

const profileOf = (env: Record<string, string>): string => join(env['HOME'] ?? '', '.config/session-browser');
const profileFlag = (env: Record<string, string>): string => `--user-data-dir=${profileOf(env)}`;

/** Undefined for what is not a link to a page. It becomes an argument of the browser. */
const webAddress = (text: string): string | undefined =>
  /^https?:\/\//i.test(text) && URL.canParse(text) ? text : undefined;

/** Chromium refuses a profile whose lock names another computer, or a process that has ended, with a dialog. */
async function clearProfile(profile: string): Promise<void> {
  const owner = await readlink(join(profile, 'SingletonLock')).catch(() => '');
  const pid = Number(/-(\d+)$/.exec(owner)?.[1]);
  const isAlive = () => pid > 1 && readCommand(pid).some((argument) => argument.includes(profile));
  // Left by a runtime that crashed. Its display is gone.
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    if (!isAlive()) break;
    process.kill(pid, signal);
    for (let waited = 0; isAlive() && waited < 2_000; waited += 50) await sleep(50);
  }
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    await rm(join(profile, name), { force: true });
  }
}

/** Without a port nothing is printed. The lock is there once it takes links. */
async function lockOf(profile: string, child: ChildProcess): Promise<void> {
  const deadline = performance.now() + START_MS;
  while (child.exitCode === null && child.signalCode === null && performance.now() < deadline) {
    if (await readlink(join(profile, 'SingletonLock')).catch(() => '')) return;
    await sleep(50);
  }
  throw new Error('the browser did not start');
}

/** What a browser says of its endpoint on stderr. Never forward its log, which can have addresses in it. */
async function said(child: ChildProcess, wanted: RegExp): Promise<string> {
  const { stderr } = child;
  if (!stderr) throw new Error('the browser has no output');
  const lines = createInterface({ input: stderr });
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const failed = () => {
        reject(new Error('the browser did not start'));
      };
      child.once('error', failed);
      child.once('exit', failed);
      lines.once('close', failed);
      timeout = setTimeout(failed, START_MS);
      lines.on('line', (line) => {
        const found = wanted.exec(line)?.[1];
        if (found !== undefined) resolve(found);
      });
    });
  } finally {
    clearTimeout(timeout);
    lines.close();
    stderr.resume();
  }
}

function askToClose(control: string, otherwise: () => void): void {
  const socket = new WebSocket(control, { handshakeTimeout: 1_000 });
  socket.once('open', () => {
    socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
  });
  socket.on('error', otherwise);
}

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

/** Containers often give 64 MB, with which pages crash. */
const hasSmallSharedMemory = (): Promise<boolean> =>
  statfs('/dev/shm').then(
    ({ bsize, blocks }) => bsize * blocks < 512 * 1024 * 1024,
    () => true,
  );

const readCommand = (pid: number): string[] => {
  try {
    return readFileSync(`/proc/${String(pid)}/cmdline`, 'utf8').split('\0');
  } catch {
    return [];
  }
};

/** The processes of the agent's tool: its commands, and the one through which they reach the browser. */
function toolProcesses(): { pid: number; args: string[] }[] {
  let entries: string[] = [];
  try {
    entries = readdirSync('/proc');
  } catch {
    // Not Linux, so there is none.
  }
  return entries
    .filter((entry) => /^\d+$/.test(entry))
    .map((entry) => ({ pid: Number(entry), args: readCommand(Number(entry)) }))
    .filter(({ args }) => basename(args[0]?.split(' ')[0] ?? '') === 'agent-browser');
}

/** One that still runs, such as a wait for a page. Only commands are started with an address to attach to. */
const hasCommand = (): boolean => toolProcesses().some(({ args }) => args.includes('--cdp'));

/** Ends the process through which the agent's commands reach the browser. The next command starts another. */
function detachController(): void {
  for (const { pid } of toolProcesses()) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // It has just ended, or belongs to somebody else.
    }
  }
}

/** The first line. Refuses what is not one of ours. */
async function requestOf(client: Socket): Promise<Request> {
  let text = '';
  client.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    client.on('data', (chunk) => {
      text += String(chunk);
      const end = text.indexOf('\n');
      if (end === -1 && text.length <= MAX_REQUEST) return;
      try {
        resolve(Request.parse(JSON.parse(text.slice(0, end))));
      } catch {
        reject(new Error('not a request'));
      }
    });
    client.once('close', () => {
      reject(new Error('left without a request'));
    });
  });
}
