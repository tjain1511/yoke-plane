import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFile, rm } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { AccessPort } from '@yoke/contracts';
import { z } from 'zod';
import { SharedBrowser, WAIT_MS } from './shared-browser.ts';

/**
 * What the commands on the machine ask, as one line of JSON. `use`: a command of the agent. `open`: a link, or
 * the browser itself, for a person, which waits for nobody. `ask`: the agent needs a person.
 */
const Request = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('use') }),
  z.object({ kind: z.literal('open'), text: z.string().max(8_192) }),
  z.object({ kind: z.literal('ask'), text: z.string().trim().min(1).max(4_096) }),
]);
type Request = z.infer<typeof Request>;
const MAX_REQUEST = 32_768;
/** On a small machine right after the installation, with the harness at work, it can take 20 seconds. */
const START_MS = 60_000;

/** One visible Firefox per guest. Callers can request a start, never supply flags or an environment. */
export class SessionBrowser {
  #socket?: Server;
  #starting: Promise<number> | undefined;
  #child: ChildProcess | undefined;
  #port: number | undefined;
  #closed = false;

  readonly shared: SharedBrowser;
  readonly #waitMs: number;
  /** Whether the agent may use it. People always may. */
  agentMayUse = true;

  constructor(waitMs = WAIT_MS) {
    this.shared = new SharedBrowser(waitMs);
    this.#waitMs = waitMs;
  }

  get port(): number | undefined {
    return this.#port;
  }

  async listen(directory: string, desktop: () => Promise<Record<string, string>>): Promise<void> {
    const address = join(directory, 'user/browser.sock');
    await rm(address, { force: true });
    const server = createServer((client) => {
      client.on('error', () => client.destroy());
      requestOf(client)
        .then((request) => this.#answer(request, () => this.#ready(directory, desktop)))
        .then(
          (answer) => client.end(answer),
          () => client.end(),
        );
    });
    this.#socket = server;
    server.listen(address);
    await once(server, 'listening');
  }

  /** The port, or why there is none: `off`, `held`, `starting`, and `done` for what a person did. */
  async #answer(request: Request, ready: () => Promise<number>): Promise<string> {
    if (request.kind === 'open') {
      // Said at once: the first link may have to wait for the installation.
      if (request.text !== '') this.shared.opened(request.text);
      return String(await ready());
    }
    if (!this.agentMayUse) return 'off';
    if (request.kind === 'ask') {
      // So that whoever opens the desktop finds it there.
      ready().catch(() => undefined);
      return (await this.shared.ask(request.text)) === 'free' ? 'done' : 'held';
    }
    const since = performance.now();
    if ((await this.shared.free()) === 'held') return 'held';
    return this.#soon(ready(), this.#waitMs - (performance.now() - since));
  }

  /** An installation can take minutes. It goes on, and the next command finds more of it done. */
  async #soon(port: Promise<number>, waitMs: number): Promise<string> {
    const limit = new AbortController();
    const late = sleep(Math.max(0, waitMs), 'starting', { signal: limit.signal });
    try {
      return String(await Promise.race([port, late]));
    } finally {
      late.catch(() => undefined);
      port.catch(() => undefined);
      limit.abort();
    }
  }

  #ready(directory: string, desktop: () => Promise<Record<string, string>>): Promise<number> {
    this.#starting ??= this.#start(directory, desktop).finally(() => {
      this.#starting = undefined;
    });
    return this.#starting;
  }

  async #start(directory: string, desktop: () => Promise<Record<string, string>>): Promise<number> {
    if (this.#port) return this.#port;
    const env = await desktop();
    const deadline = performance.now() + 300_000;
    while (!this.#closed && performance.now() < deadline) {
      const state = await readFile(join(directory, 'browser'), 'utf8').catch(() => '');
      if (state.trim() === 'failed') break;
      if (state.trim() === 'ready') return this.#launch(env);
      await sleep(250);
    }
    throw new Error('browser installation unavailable');
  }

  async #launch(env: Record<string, string>): Promise<number> {
    const child = spawn('firefox', ['--remote-debugging-port', '0', 'about:blank'], {
      env,
      cwd: env['HOME'],
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    this.#child = child;
    // Not `close`: programs that Firefox started can hold its output open after it has ended.
    child.once('exit', () => {
      if (this.#child === child) {
        this.#child = undefined;
        this.#port = undefined;
      }
    });
    // Firefox reports its ephemeral loopback endpoint on stderr. Never forward browser logs or URLs.
    const lines = createInterface({ input: child.stderr });
    try {
      this.#port = await new Promise<number>((resolve, reject) => {
        const failed = () => {
          reject(new Error('Firefox did not start'));
        };
        child.once('error', failed);
        child.once('exit', failed);
        lines.once('close', failed);
        const timeout = setTimeout(failed, START_MS);
        lines.once('close', () => {
          clearTimeout(timeout);
        });
        lines.on('line', (line) => {
          const match = /^WebDriver BiDi listening on ws:\/\/127\.0\.0\.1:(\d+)$/.exec(line);
          if (!match) return;
          const port = AccessPort.safeParse(Number(match[1]));
          if (port.success) resolve(port.data);
          else failed();
        });
      });
      return this.#port;
    } catch (error) {
      child.kill();
      throw error;
    } finally {
      lines.close();
      child.stderr.resume();
    }
  }

  stop(): void {
    this.#port = undefined;
    this.#child?.kill();
  }

  close(): void {
    this.#closed = true;
    this.#socket?.close();
    this.stop();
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
