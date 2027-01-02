import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { RfbClient } from '@yoke/testing/rfb-client';
import { FAKE_PRESSED, FAKE_SCREEN, installFakeDesktop } from '@yoke/testing/vnc-server';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Desktop, type DesktopOptions } from './desktop.ts';
import type { VncConnection } from './rfb.ts';

let root: string;
const open: { close: () => unknown }[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'yoke-desk-'));
  await mkdir(join(root, 'tmp'));
  vi.stubEnv('TMPDIR', join(root, 'tmp'));
  // Without what the image of the tests may have.
  vi.stubEnv('PATH', `${join(root, 'bin')}:/bin`);
});
afterEach(async () => {
  for (const opened of open.splice(0).reverse()) await opened.close();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function desktop(options: Partial<DesktopOptions> = {}): Desktop {
  const made = new Desktop({
    mode: 'on_demand',
    installerDir: undefined,
    workdir: () => root,
    env: () => ({ PATH: process.env['PATH'] ?? '' }),
    log: pino({ level: 'silent' }),
    timing: { pollMs: 10, restartMs: 20 },
    ...options,
  });
  open.push(made);
  return made;
}

function look({ input, output }: VncConnection): RfbClient {
  const client = new RfbClient((bytes) => input.write(bytes));
  output.on('data', (bytes: Buffer) => {
    client.receive(bytes);
  });
  open.push({ close: () => output.destroy() });
  return client;
}
const until = (check: () => boolean | Promise<boolean>) =>
  vi.waitFor(async () => {
    expect(await check()).toBe(true);
  }, 5_000);

const DRIVE = { viewOnly: false, clipboard: true };
const WATCH = { viewOnly: true, clipboard: false };
const nothing = () => undefined;

describe('a desktop', () => {
  it('starts the desktop on the first CLI request and shares one private browser with the viewer', async () => {
    const bin = join(root, 'bin');
    await installFakeDesktop(bin);
    await mkdir(join(root, 'user'));
    await writeFile(join(root, 'browser'), 'ready');
    await writeFile(
      join(bin, 'firefox'),
      `#!/bin/sh
echo "$DISPLAY $*" >>${root}/launches
echo 'WebDriver BiDi listening on ws://127.0.0.1:44556' >&2
exec sleep 600
`,
      { mode: 0o755 },
    );
    const made = desktop({ installerDir: root });
    await made.enableBrowser();
    const ask = async (request: object = { kind: 'use' }) => {
      const socket = connect(join(root, 'user/browser.sock'));
      socket.write(`${JSON.stringify(request)}\n`);
      let result = '';
      for await (const bytes of socket) result += String(bytes);
      return result;
    };
    expect(made.env).toEqual({});
    expect(made.shellEnv).toEqual({ BROWSER: join(root, 'user/open') });
    expect(await Promise.all([ask(), ask()])).toEqual(['44556', '44556']);
    await made.connect(DRIVE, nothing);
    expect(await ask()).toBe('44556');
    expect(made.browserPort).toBe(44556);
    await writeFile(join(bin, 'agent-browser'), '#!/bin/sh\necho "$# $*" >>calls\n', { mode: 0o755 });
    const launch = (args: string[]) =>
      promisify(execFile)(join(root, 'user/open'), args, { cwd: root, env: { PATH: bin } });
    const url = 'https://example.test/oauth?a=1&b=2';
    await launch([]);
    await launch([url]);
    await expect(launch(['--help'])).rejects.toThrow();
    await until(
      async () => (await readFile(join(root, 'calls'), 'utf8')) === `1 open-link\n2 open-link ${url}\n`,
    );
    // A person has it: links still open, and the agent may not use it at all where a setting says so.
    const person = made.holdBrowser();
    person.hold(true);
    expect(await ask({ kind: 'open', text: url })).toBe('44556');
    expect(made.browserState).toMatchObject({ held: true, opened: { site: 'example.test' } });
    const waiting = ask();
    person.hold(false);
    expect(await waiting).toBe('44556');
    expect(await ask({ kind: 'anything else' })).toBe('');
    made.letAgentBrowse(false);
    expect(await ask()).toBe('off');
    expect(await ask({ kind: 'ask', text: 'Sign in' })).toBe('off');
    expect(await ask({ kind: 'open', text: '' })).toBe('opened');
    expect(made.browserPort).toBeUndefined();
    // The answer comes when the program was started, which is before it wrote anything.
    const launches = () => readFile(join(root, 'launches'), 'utf8');
    const first = ':7 --remote-debugging-port 0 about:blank\n:7 about:blank\n';
    await until(async () => (await launches()) === first);
    expect(await ask({ kind: 'open', text: url })).toBe('opened');
    await until(async () => /\n:7 https:\S+\n$/.test(await launches()));
  });

  it('opens the browser for people when the controller of the agent is missing', async () => {
    const bin = join(root, 'bin');
    await installFakeDesktop(bin);
    await mkdir(join(root, 'user'));
    const made = desktop({ installerDir: root });
    await made.enableBrowser();
    await writeFile(join(bin, 'agent-browser'), '#!/bin/sh\nexit 69\n', { mode: 0o755 });
    await writeFile(join(bin, 'chromium'), '#!/bin/sh\necho "$# $*" >>calls\n', { mode: 0o755 });
    const launch = (args: string[]) =>
      promisify(execFile)(join(root, 'user/open'), args, { cwd: root, env: { PATH: bin, HOME: root } });
    await launch([]);
    await launch(['https://example.test/a']);
    // With the profile of the session, so that the agent does not get a second one later.
    const own = `--user-data-dir=${root}/.config/session-browser --no-first-run`;
    const calls = `2 ${own}\n3 ${own} https://example.test/a\n`;
    await until(async () => (await readFile(join(root, 'calls'), 'utf8')) === calls);
  });

  it('starts another browser while a program of the last one still holds its output', async () => {
    const bin = join(root, 'bin');
    await installFakeDesktop(bin);
    await mkdir(join(root, 'user'));
    await writeFile(join(root, 'browser'), 'ready');
    await writeFile(
      join(bin, 'firefox'),
      `#!/bin/sh
echo start >>${root}/launches
sleep 5 &
echo "WebDriver BiDi listening on ws://127.0.0.1:4455$(wc -l <${root}/launches | tr -d ' ')" >&2
while [ ! -e ${root}/end ]; do sleep 0.05; done
rm ${root}/end
`,
      { mode: 0o755 },
    );
    vi.stubEnv('PATH', `${bin}:/bin:/usr/bin`);
    const made = desktop({ installerDir: root });
    await made.enableBrowser();
    const ask = async () => {
      const socket = connect(join(root, 'user/browser.sock'));
      socket.write('{"kind":"use"}\n');
      let result = '';
      for await (const bytes of socket) result += String(bytes);
      return result;
    };
    expect(await ask()).toBe('44551');
    await writeFile(join(root, 'end'), '');
    await vi.waitFor(() => {
      expect(made.browserPort).toBeUndefined();
    }, 2_000);
    expect(await ask()).toBe('44552');
  });

  it('opens nothing but one web address', async () => {
    const bin = join(root, 'bin');
    await installFakeDesktop(bin);
    await mkdir(join(root, 'user'));
    await desktop({ installerDir: root }).enableBrowser();
    await writeFile(join(bin, 'agent-browser'), '#!/bin/sh\nprintf "%s|" "$@" >>calls\n', { mode: 0o755 });
    const launch = (...args: string[]) =>
      promisify(execFile)(join(root, 'user/open'), args, { cwd: root, env: { PATH: bin } });
    for (const hostile of ['file:///etc/passwd', 'javascript:alert(1)', '--cdp=1', ' https://a.test', '']) {
      await expect(launch(hostile)).rejects.toThrow();
    }
    await expect(launch('https://a.test', '--session')).rejects.toThrow();
    // What a shell would make something of stays one argument.
    const url = `https://a.test/$(touch ${root}/owned)\n; touch ${root}/owned?${'x'.repeat(20_000)}`;
    await launch(url);
    await until(async () => (await readFile(join(root, 'calls'), 'utf8')) === `open-link|${url}|`);
    await expect(stat(join(root, 'owned'))).rejects.toThrow();
  });

  it('opens sign-in URLs from desktop programs on the same display', async () => {
    const bin = join(root, 'bin');
    await installFakeDesktop(bin);
    const url = 'https://example.test/oauth?state=a&redirect_uri=http%3A%2F%2F127.0.0.1%3A1234';
    await writeFile(join(bin, 'firefox'), '#!/bin/sh\necho "$DISPLAY $# $1" >>calls\n', { mode: 0o755 });
    const launch = `xdg-open "${url}" && "$BROWSER" "${url}"`;
    await writeFile(join(bin, 'jwm'), `#!/bin/sh\n${launch}\nexec sleep 600\n`);
    const made = desktop();
    expect(made.shellEnv).toEqual({});
    await made.connect(DRIVE, nothing);
    await promisify(execFile)('/bin/sh', ['-c', '"$BROWSER" "$1"', 'sh', url], {
      cwd: root,
      env: { PATH: bin, ...made.shellEnv },
    });
    const line = `:7 1 ${url}\n`;
    await until(async () => (await readFile(join(root, 'calls'), 'utf8')) === line.repeat(3));
  });

  it('starts when somebody opens it, only once, and is reached by nobody else', async () => {
    await installFakeDesktop(join(root, 'bin'));
    const log = join(root, 'starts');
    const made = desktop({
      env: () => ({ PATH: process.env['PATH'] ?? '', YOKE_FAKE_VNC_LOG: log }),
    });
    expect(made.isOffered).toBe(true);
    expect(made.env).toEqual({});
    const steps: string[] = [];
    const [first, second] = await Promise.all([
      made.connect(DRIVE, (step) => steps.push(step)),
      made.connect(WATCH, nothing),
    ]);
    expect(steps).toEqual(['starting']);
    expect(made.env).toEqual({ DISPLAY: ':7' });
    expect(made.shellEnv).toEqual(made.env);
    const starts = (await readFile(log, 'utf8')).trim().split('\n');
    expect(starts).toHaveLength(1);
    expect(starts[0]).toContain('-nolisten tcp -rfbport -1');

    const [directory = ''] = await readdir(join(root, 'tmp'));
    expect((await stat(join(root, 'tmp', directory))).mode & 0o777).toBe(0o700);
    expect((await stat(join(root, 'tmp', directory, 'passwords'))).mode & 0o777).toBe(0o600);

    const driver = look(first);
    const watcher = look(second);
    await until(() => driver.updates === 1 && watcher.updates === 1);
    expect([driver.width, driver.height]).toEqual([FAKE_SCREEN.width, FAKE_SCREEN.height]);
    expect(driver.shareOf(FAKE_SCREEN.colour)).toBe(1);

    // The server holds the second one to watching, whatever the browser sends.
    watcher.look();
    watcher.press(0x61);
    watcher.copy('from the watcher');
    await sleep(100);
    expect(watcher.shareOf(FAKE_SCREEN.colour)).toBe(1);
    expect(watcher.copied).toEqual([]);
    driver.look();
    driver.press(0x61);
    driver.copy('from the driver');
    await until(() => driver.shareOf(FAKE_PRESSED) === 1 && driver.copied.length === 1);
  });

  it('has the clipboard only while the last who came may have it', async () => {
    await installFakeDesktop(join(root, 'bin'));
    const made = desktop();
    look(await made.connect(DRIVE, nothing));
    look(await made.connect({ viewOnly: false, clipboard: false }, nothing));
    const set = (await readFile(join(root, 'bin/clipboard'), 'utf8')).trim().split('\n');
    expect(set).toEqual([
      '-display :7 -set SendCutText=1 -set AcceptCutText=1',
      '-display :7 -set SendCutText=0 -set AcceptCutText=0',
    ]);
  });

  it('is installed first where the machine has an installer', async () => {
    const installer = join(root, 'installer');
    await mkdir(installer);
    await promisify(execFile)('/usr/bin/mkfifo', [join(installer, 'request')]);
    await writeFile(join(installer, 'state'), 'waiting\n');
    const made = desktop({ installerDir: installer });
    expect(made.isOffered).toBe(true);
    const steps: string[] = [];
    const connecting = made.connect(DRIVE, (step) => steps.push(step));
    expect(await readFile(join(installer, 'request'), 'utf8')).toBe('desktop\n');
    await writeFile(join(installer, 'state'), 'installing\n');
    await until(() => steps.includes('installing'));
    await installFakeDesktop(join(root, 'bin'));
    await writeFile(join(installer, 'state'), 'ready\n');
    look(await connecting);
    expect(steps).toEqual(['installing', 'starting']);
  });

  it('says why there is none, and can be asked again', async () => {
    const installer = join(root, 'installer');
    await mkdir(installer);
    await promisify(execFile)('/usr/bin/mkfifo', [join(installer, 'request')]);
    await writeFile(join(installer, 'state'), 'waiting\n');
    const made = desktop({ installerDir: installer });
    for (const problem of ['no_space', 'install_failed']) {
      const connecting = made.connect(DRIVE, nothing);
      const failed = expect(connecting).rejects.toMatchObject({ problem });
      await readFile(join(installer, 'request'), 'utf8');
      await writeFile(join(installer, 'state'), 'installing\n');
      await sleep(30);
      await writeFile(join(installer, 'state'), `failed ${problem}\n`);
      await failed;
    }
  });

  it('is not offered where there can be none', async () => {
    expect(desktop().isOffered).toBe(false);
    const installer = join(root, 'installer');
    await mkdir(installer);
    await writeFile(join(installer, 'state'), 'failed unsupported_system\n');
    expect(desktop({ installerDir: installer }).isOffered).toBe(false);
    await installFakeDesktop(join(root, 'bin'));
    expect(desktop({ installerDir: installer }).isOffered).toBe(true);
    expect(desktop({ mode: 'off' }).isOffered).toBe(false);
  });

  it('starts with the machine where the profile says so, and leaves nothing behind', async () => {
    await installFakeDesktop(join(root, 'bin'));
    const made = desktop({ mode: 'always' });
    made.startEarly();
    await until(() => 'DISPLAY' in made.env);
    await made.close();
    expect(await readdir(join(root, 'tmp'))).toEqual([]);
  });

  it('starts again after its display ended', async () => {
    await installFakeDesktop(join(root, 'bin'));
    const made = desktop();
    const { output } = await made.connect(DRIVE, nothing);
    for (const pid of (await readdir('/proc')).filter((name) => /^\d+$/.test(name))) {
      const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
      if (command.includes('vnc-server.ts') && command.includes(root)) process.kill(Number(pid), 'SIGKILL');
    }
    await until(() => !('DISPLAY' in made.env));
    output.destroy();
    const again = look(await made.connect(DRIVE, nothing));
    await until(() => again.updates === 1);
  });
});
