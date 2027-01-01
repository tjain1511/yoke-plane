import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { accessSync, constants, openSync, closeSync, readFileSync, writeSync } from 'node:fs';
import { mkdir, mkdtemp, open, rm, symlink, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { DesktopProblem, type DesktopStep, type MachineBrowser } from '@yoke/contracts';
import type { Logger } from 'pino';
import { SessionBrowser } from './browser.ts';
import { DisplayProbe } from './display-probe.ts';
import { joinVnc, newVncPassword, type VncConnection, vncPasswordFile } from './rfb.ts';
import { BROWSER_SCRIPT, MANAGED_BROWSER_SCRIPT, windowManagerConfig } from './session.ts';

export interface DesktopOptions {
  /** `always`: from the start of the machine on. `off`: never. */
  mode: 'on_demand' | 'always' | 'off';
  /** Where the installer of the machine listens (`desktop-install.ts`). Missing: nothing can be installed. */
  installerDir: string | undefined;
  /** Where programs start that people open. */
  workdir: () => string;
  /** What those programs get, without the display. */
  env: () => Record<string, string>;
  log: Logger;
  /** For tests. */
  timing?: Partial<DesktopTiming>;
}

interface DesktopTiming {
  /** For the installer, which has limits of its own. */
  installMs: number;
  startMs: number;
  pollMs: number;
  restartMs: number;
}
const TIMING: DesktopTiming = { installMs: 410_000, startMs: 15_000, pollMs: 250, restartMs: 1_000 };

/** The person sees why. */
export class DesktopError extends Error {
  readonly problem: DesktopProblem;
  constructor(problem: DesktopProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

interface Running {
  display: string;
  browser: string | null;
  socket: string;
  directory: string;
  passwords: { drive: string; watch: string };
  server: ChildProcess;
  probe?: DisplayProbe;
}

const SERVER = 'Xvnc';
const WINDOW_MANAGER = 'jwm';
const BROWSERS = ['chromium', 'google-chrome-stable', 'google-chrome', 'firefox', 'chromium-browser'];

const onPath = (name: string): boolean =>
  (process.env['PATH'] ?? '').split(delimiter).some((directory) => {
    try {
      accessSync(join(directory, name), constants.X_OK);
      return directory !== '';
    } catch {
      return false;
    }
  });
const isInstalled = (): boolean => [SERVER, WINDOW_MANAGER, 'xterm'].every(onPath);

/**
 * The desktop of this machine: a display that lives in memory, with a VNC server that only this user of
 * this machine reaches, through a socket in a directory of its own. Nothing of it exists before somebody
 * asks. Then it stays until the machine ends, because programs of the agent run on it.
 */
export class Desktop {
  readonly #options: DesktopOptions;
  readonly #timing: DesktopTiming;
  #running: Running | undefined;
  #starting: Promise<Running> | undefined;
  readonly #listeners = new Set<(step: DesktopStep) => void>();
  #step: DesktopStep | undefined;
  #closed = false;
  #browser: SessionBrowser | undefined;
  #launcher: string | undefined;

  get browserPort(): number | undefined {
    return this.#browser?.port;
  }

  get offersBrowser(): boolean {
    return this.#browser !== undefined;
  }

  /** Who has the browser, and what people should know of it. Undefined without one to share. */
  get browserState(): MachineBrowser | undefined {
    return this.#browser?.shared.state;
  }

  onBrowserChange(listener: () => void): void {
    this.#browser?.shared.onChange(listener);
  }

  /** At the start and the end of each turn. Without one nobody waits for a person. */
  letAgentBrowse(may: boolean): void {
    if (this.#browser) this.#browser.agentMayUse = may;
  }
  turnStarted(): void {
    this.#browser?.turnStarted();
  }
  turnEnded(): void {
    this.#browser?.turnEnded();
  }

  /** How long the display takes to answer now. Null while there is none. */
  async answerMs(): Promise<number | null> {
    return (await this.#running?.probe?.ask()) ?? null;
  }

  /** For one connection of somebody who uses the desktop. `end` is for when it is gone. */
  holdBrowser(): { hold: (held: boolean) => void; end: () => void } {
    const holder = {};
    const shared = this.#browser?.shared;
    return {
      hold: (held) => {
        if (held) shared?.take(holder);
        else shared?.handBack(holder);
      },
      end: () => shared?.leave(holder),
    };
  }

  async enableBrowser(): Promise<void> {
    const { installerDir, env } = this.#options;
    if (!installerDir || !this.isOffered) return;
    const launcher = join(installerDir, 'user/open');
    await writeFile(launcher, MANAGED_BROWSER_SCRIPT, { mode: 0o700 });
    const browser = new SessionBrowser();
    await browser.listen(installerDir, async () => {
      if (this.#running && this.#installerState('browser') === 'failed') {
        if (await this.#askInstaller()) await sleep(this.#timing.pollMs);
      }
      const { display } = await this.#ensure();
      return { ...env(), DISPLAY: display };
    });
    this.#browser = browser;
    this.#launcher = launcher;
  }

  constructor(options: DesktopOptions) {
    this.#options = options;
    this.#timing = { ...TIMING, ...options.timing };
  }

  /** Whether this machine can show one, now or after installing it. */
  get isOffered(): boolean {
    if (this.#options.mode === 'off') return false;
    return isInstalled() || !['', 'failed unsupported_system'].includes(this.#installerState());
  }

  /** What programs need to appear on the desktop. Empty while there is none. */
  get env(): Record<string, string> {
    return this.#running ? { DISPLAY: this.#running.display } : {};
  }

  /** Browser discovery for terminal and SSH clients without changing the harness PATH. */
  get shellEnv(): Record<string, string> {
    const browser = this.#launcher ?? this.#running?.browser;
    return browser ? { ...this.env, BROWSER: browser } : this.env;
  }

  /** Where the profile wants a desktop from the start. Nobody waits for it. */
  startEarly(): void {
    if (this.#options.mode !== 'always' || !this.isOffered) return;
    this.#ensure().catch((error: unknown) => {
      this.#options.log.warn({ err: error }, 'the desktop did not start with the machine');
    });
  }

  /** A connection of one person, who may do what `viewOnly` and `clipboard` say. */
  async connect(
    { viewOnly, clipboard }: { viewOnly: boolean; clipboard: boolean },
    onStep: (step: DesktopStep) => void,
  ): Promise<VncConnection> {
    if (this.#step) onStep(this.#step);
    this.#listeners.add(onStep);
    let running: Running;
    try {
      running = await this.#ensure();
    } finally {
      this.#listeners.delete(onStep);
    }
    // One setting for all, so the last one who uses the desktop decides. The server starts without it, and
    // gives nothing to those who only watch.
    if (!viewOnly) await this.#allowClipboard(running, clipboard);
    const socket = connect(running.socket);
    const signal = AbortSignal.timeout(this.#timing.startMs);
    try {
      await once(socket, 'connect', { signal });
      return await joinVnc(socket, running.passwords[viewOnly ? 'watch' : 'drive'], signal);
    } catch (error) {
      socket.destroy();
      throw error;
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    // Before the display, without which it would end at once.
    await this.#browser?.close();
    // What is being installed is of no use any more, and ends with the machine.
    const running = this.#running;
    if (running) await this.#end(running);
  }

  #ensure(): Promise<Running> {
    if (this.#running) return Promise.resolve(this.#running);
    this.#starting ??= this.#prepare().finally(() => {
      this.#starting = undefined;
      this.#step = undefined;
    });
    return this.#starting;
  }

  #say(step: DesktopStep): void {
    if (this.#step === step) return;
    this.#step = step;
    for (const listener of this.#listeners) listener(step);
  }

  async #prepare(): Promise<Running> {
    const since = performance.now();
    // Also when the screen is there: the installer may still owe a browser.
    const asked = await this.#askInstaller();
    if (!isInstalled()) {
      if (!asked) throw new DesktopError('install_failed', 'the installer of this machine does not answer');
      this.#say('installing');
      await this.#installed();
    }
    const installedAt = performance.now();
    this.#say('starting');
    const running = await this.#start().catch((error: unknown) => {
      this.#options.log.error({ err: error }, 'the desktop did not start');
      throw new DesktopError('start_failed', 'the desktop did not start');
    });
    this.#running = running;
    this.#options.log.info(
      {
        display: running.display,
        installMs: Math.round(installedAt - since),
        startMs: Math.round(performance.now() - installedAt),
      },
      'the desktop is on',
    );
    return running;
  }

  #installerState(file = 'state'): string {
    const { installerDir } = this.#options;
    if (installerDir === undefined) return '';
    try {
      return readFileSync(join(installerDir, file), 'utf8').trim();
    } catch {
      return '';
    }
  }

  /** False when nobody listens. Opening a FIFO for that must not wait, or a missing reader would block us. */
  async #askInstaller(): Promise<boolean> {
    const { installerDir } = this.#options;
    if (installerDir === undefined) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      // At work already.
      if (this.#installerState() === 'installing') return true;
      try {
        const fifo = openSync(join(installerDir, 'request'), constants.O_WRONLY | constants.O_NONBLOCK);
        try {
          writeSync(fifo, 'desktop\n');
        } finally {
          closeSync(fifo);
        }
        return true;
      } catch {
        // With everything there, it has left.
        if (isInstalled()) return false;
        await sleep(200);
      }
    }
    return false;
  }

  async #installed(): Promise<void> {
    const deadline = performance.now() + this.#timing.installMs;
    // The state is that of an earlier attempt until the installer took the request.
    const before = this.#installerState();
    let taken = !before.startsWith('failed');
    const patience = performance.now() + 2_000;
    for (;;) {
      const state = this.#installerState();
      if (state === 'ready' && isInstalled()) return;
      if (state !== before || performance.now() > patience) taken = true;
      if (taken && state.startsWith('failed')) {
        const problem = DesktopProblem.safeParse(state.split(' ')[1]).data ?? 'install_failed';
        throw new DesktopError(problem, `the desktop could not be installed: ${problem}`);
      }
      if (this.#closed || performance.now() > deadline) {
        throw new DesktopError('install_failed', 'the desktop was not installed in time');
      }
      await sleep(this.#timing.pollMs);
    }
  }

  async #start(): Promise<Running> {
    const { workdir, env, log } = this.#options;
    // Short, because the path of a socket has at most about a hundred characters.
    const directory = await mkdtemp(join(tmpdir(), 'yoke-desktop-'));
    const file = (name: string) => join(directory, name);
    const passwords = { drive: newVncPassword(), watch: newVncPassword() };
    await writeFile(file('passwords'), vncPasswordFile(passwords), { mode: 0o600 });
    if (this.#launcher) await symlink(this.#launcher, file('browser'));
    else await writeFile(file('browser'), BROWSER_SCRIPT, { mode: 0o700 });
    const hasBrowser = this.#options.installerDir !== undefined || BROWSERS.some(onPath);
    if (hasBrowser) {
      await mkdir(file('bin'));
      await symlink('../browser', file('bin/xdg-open'));
    }
    const browser = hasBrowser ? file('browser') : null;
    await writeFile(file('jwm.xml'), windowManagerConfig(browser));
    const output = await open(file('log'), 'a', 0o600);
    try {
      const server = spawn(
        SERVER,
        [
          // It takes the first number that is free: on the local provider machines share one system.
          ...['-displayfd', '3', '-nolisten', 'tcp', '-rfbport', '-1', '-rfbunixpath', file('vnc')],
          ...['-SecurityTypes', 'VncAuth', '-PasswordFile', file('passwords')],
          ...['-geometry', '1280x800', '-depth', '24', '-AlwaysShared', '-desktop', 'Yoke Plane'],
          // Only what somebody copies, not everything that is selected. Off until a person may have it.
          ...['-SendPrimary=0', '-SetPrimary=0', '-SendCutText=0', '-AcceptCutText=0'],
          // The platform decides how long somebody may be connected.
          ...['-IdleTimeout=0'],
        ],
        { cwd: directory, env: env(), stdio: ['ignore', output.fd, output.fd, 'pipe'] },
      );
      const running: Running = { display: '', browser, socket: file('vnc'), directory, passwords, server };
      try {
        running.display = `:${await displayNumber(server, this.#timing.startMs)}`;
        running.probe = new DisplayProbe(running.display);
      } catch (error) {
        await this.#end(running);
        throw error;
      }
      server.once('exit', (code, signal) => {
        running.probe?.close();
        if (!this.#closed) log.warn({ code, signal }, 'the desktop ended');
        if (this.#running === running) {
          this.#browser?.stop();
          this.#running = undefined;
        }
        rm(directory, { recursive: true, force: true }).catch(() => undefined);
      });
      this.#manageWindows(running, workdir());
      return running;
    } finally {
      await output.close();
    }
  }

  /** Windows without a manager cannot be moved, so there is always one, for as long as the display lives. */
  #manageWindows({ display, server, directory, browser }: Running, cwd: string): void {
    const again = () => {
      if (server.exitCode !== null || server.signalCode !== null) return;
      const env = { ...this.#options.env() };
      if (browser) {
        // Keep the image's own xdg-open first. Minimal images only have the tray launcher.
        env['PATH'] = [env['PATH'], join(directory, 'bin')].filter(Boolean).join(delimiter);
        env['BROWSER'] = browser;
      }
      const child = spawn(WINDOW_MANAGER, ['-f', join(directory, 'jwm.xml')], {
        cwd,
        env: { ...env, DISPLAY: display },
        stdio: 'ignore',
      });
      const leave = () => child.kill();
      server.once('exit', leave);
      child.once('error', (error) => {
        this.#options.log.error({ err: error }, 'the window manager did not start');
      });
      child.once('exit', () => {
        server.off('exit', leave);
        setTimeout(again, this.#timing.restartMs).unref();
      });
    };
    again();
  }

  async #allowClipboard({ display }: Running, allowed: boolean): Promise<void> {
    const value = allowed ? '1' : '0';
    const child = spawn(
      'vncconfig',
      ['-display', display, '-set', `SendCutText=${value}`, '-set', `AcceptCutText=${value}`],
      { env: { ...this.#options.env(), DISPLAY: display }, stdio: 'ignore' },
    );
    const code = await new Promise<number | null>((resolve) => {
      child.once('error', () => {
        resolve(null);
      });
      child.once('exit', resolve);
    });
    // Without it the clipboard stays off, which is safe, or on, which is not.
    if (code !== 0 && !allowed)
      throw new DesktopError('start_failed', 'the clipboard could not be turned off');
    if (code !== 0) this.#options.log.warn('the clipboard of the desktop could not be turned on');
  }

  async #end({ server, directory }: Running): Promise<void> {
    if (server.pid !== undefined && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill('SIGTERM');
      const killer = setTimeout(() => server.kill('SIGKILL'), 1_000);
      await exited;
      clearTimeout(killer);
    }
    await rm(directory, { recursive: true, force: true });
  }
}

/** The server writes it once it takes connections. */
async function displayNumber(server: ChildProcess, limitMs: number): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  return new Promise<string>((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('the display did not open in time'));
    }, limitMs);
    server.once('error', reject);
    server.once('exit', () => {
      reject(new Error('the display ended at once'));
    });
    let text = '';
    (server.stdio[3] as Readable).on('data', (chunk) => {
      text += String(chunk);
      const number = /^(\d+)\n/.exec(text)?.[1];
      if (number !== undefined) resolve(number);
    });
  }).finally(() => {
    clearTimeout(timer);
  });
}
