import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { AccessPort } from '@yoke/contracts';

/** One visible Firefox per guest. Callers can request a start, never supply flags or an environment. */
export class SessionBrowser {
  #socket?: Server;
  #starting: Promise<number> | undefined;
  #child: ChildProcess | undefined;
  #port: number | undefined;
  #closed = false;

  get port(): number | undefined {
    return this.#port;
  }

  async listen(directory: string, desktop: () => Promise<Record<string, string>>): Promise<void> {
    const address = join(directory, 'user/browser.sock');
    await rm(address, { force: true });
    const server = createServer((client) => {
      client.on('error', () => client.destroy());
      this.#starting ??= this.#start(directory, desktop).finally(() => {
        this.#starting = undefined;
      });
      this.#starting.then(
        (port) => client.end(String(port)),
        () => client.end(),
      );
    });
    this.#socket = server;
    server.listen(address);
    await once(server, 'listening');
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
        const timeout = setTimeout(failed, 30_000);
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
