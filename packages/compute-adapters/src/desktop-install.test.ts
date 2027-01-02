import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createServer as createSocketServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_BROWSER_COMMAND, DESKTOP_INSTALLER, desktopEnv, PREPARE_DESKTOP } from './desktop-install.ts';

const run = promisify(execFile);

let root: string;
let server: Server;
let url: string;
let archive: Buffer;
let installer: ChildProcess | undefined;

/** All that the installer finds, so that nothing of the image of the tests counts. */
const NEEDED =
  'awk cat chmod cp curl date env grep id ln mkdir mktemp mv rm sh sha256sum tail uname wget'.split(' ');

/** Machines of its own, whose `apt-get` puts the programs into a directory. */
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'desk-install-'));
  for (const directory of ['tools', 'run', 'home', 'pack/firefox']) {
    await mkdir(join(root, directory), { recursive: true });
  }
  for (const name of NEEDED) {
    const { stdout } = await run('sh', ['-c', `command -v ${name} || true`]);
    if (stdout.startsWith('/')) await symlink(stdout.trim(), join(root, 'tools', name));
  }
  await tool('ldd', 'echo "ldd (Debian GLIBC 2.41) 2.41"');
  await tool('df', 'echo header; echo "disk 9 9 9000000 1% /"');
  await tool('apt-cache', 'exit 1');
  await tool('flock', 'exit 0');
  await tool('timeout', 'shift; exec "$@"');
  await tool(
    'apt-get',
    `echo "$*" >>${root}/asked
[ ! -e ${root}/broken ] || exit 100
case "$*" in
  *recommends' chromium') cp ${root}/pack/chromium ${root}/tools/chromium;;
  *install*chrome.deb*) cp ${root}/pack/chromium ${root}/tools/google-chrome-stable;;
  'purge -y '*) rm ${root}/tools/$3;;
esac
case "$*" in *tigervnc*) for name in Xvnc jwm xterm; do printf '#!/bin/sh\\n' >${root}/tools/$name; chmod +x ${root}/tools/$name; done;; esac`,
  );
  await writeFile(join(root, 'pack/firefox/firefox'), '#!/bin/sh\necho browser\n');
  await chmod(join(root, 'pack/firefox/firefox'), 0o755);
  await writeFile(join(root, 'pack/chromium'), `#!/bin/sh\necho "$*" >>${root}/trials\necho it-works\n`);
  await chmod(join(root, 'pack/chromium'), 0o755);
  // Not every image of the tests has `xz`, so this one unpacks without looking.
  await tool(
    'tar',
    `case "$1" in
    -xJf) cp -R ${root}/pack/firefox "$4/";;
    -xzOf) echo '#!/bin/sh'; echo 'echo controller';;
    *) exit 1;;
  esac`,
  );
  archive = Buffer.from('a synthetic archive');
  server = createServer((_request, response) => response.end(archive));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  await run('mkfifo', [join(root, 'run/request')]);
});
afterEach(async () => {
  if (installer?.pid !== undefined && installer.exitCode === null) {
    const exited = once(installer, 'exit');
    // With all that it started, which would go on writing into the directory.
    process.kill(-installer.pid, 'SIGKILL');
    await exited;
  }
  installer = undefined;
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

async function tool(name: string, script: string) {
  await writeFile(join(root, 'tools', name), `#!/bin/sh\n${script}\n`);
  await chmod(join(root, 'tools', name), 0o755);
}
async function start(mode: 'on_demand' | 'always', sum = createHash('sha256').update(archive).digest('hex')) {
  const digest = createHash('sha256').update(archive).digest('hex');
  const script = DESKTOP_INSTALLER.replace(/digest=[0-9a-f]{64}/g, 'digest=' + digest).replace(
    /source="https:.*tgz"/,
    `source="${url}/controller"`,
  );
  await writeFile(join(root, 'install.sh'), script);
  const versions = ['1.2.3', url, sum, sum, '4.5.6-1', url, sum, sum];
  installer = spawn('/bin/sh', [join(root, 'install.sh'), join(root, 'run'), mode, ...versions], {
    env: {
      YOKE_DESKTOP_SETTINGS: join(root, 'etc'),
      YOKE_DESKTOP_HOME: join(root, 'home'),
      YOKE_DESKTOP_LINKS: join(root, 'tools'),
      PATH: join(root, 'tools'),
    },
    stdio: 'ignore',
    detached: true,
  });
}
const POLICY = 'policies/recommended/yoke.json';
const browser = () => readFile(join(root, 'run/browser'), 'utf8');
const installed = () =>
  vi.waitFor(() => {
    expect(installer?.exitCode).toBe(0);
  }, 5_000);
const state = () => readFile(join(root, 'run/state'), 'utf8').catch(() => '');
const asked = () => readFile(join(root, 'asked'), 'utf8').catch(() => '');
const ask = () => writeFile(join(root, 'run/request'), 'desktop\n');
const stateIs = (wanted: string) =>
  vi.waitFor(async () => {
    expect(await state()).toBe(`${wanted}\n`);
  }, 5_000);

describe('agent-browser on the machine', () => {
  /** Against a runtime that answers the same each time. */
  async function command(answer: string | ((said: Promise<unknown>) => Promise<string>), ...args: string[]) {
    const heard: unknown[] = [];
    const runtime = createSocketServer((client) => {
      client.on('data', (line) => {
        heard.push(JSON.parse(String(line)));
        if (typeof answer === 'string') client.end(answer);
        else void answer(said).then((text) => client.end(text));
      });
    });
    await mkdir(join(root, 'run/user'), { recursive: true });
    runtime.listen(join(root, 'run/user/browser.sock'));
    await once(runtime, 'listening');
    await mkdir(join(root, 'desktop'), { recursive: true });
    await writeFile(join(root, 'desktop/agent-browser'), '#!/bin/sh\nshift 4\necho "$#:$*:${TOKEN:-}"\n');
    await chmod(join(root, 'desktop/agent-browser'), 0o755);
    await symlink(process.execPath, join(root, 'desktop/node')).catch(() => undefined);
    const script = AGENT_BROWSER_COMMAND.replaceAll('/run/yoke-desktop', join(root, 'run')).replaceAll(
      '/opt/yoke/desktop',
      join(root, 'desktop'),
    );
    const env = { PATH: process.env['PATH'], HOME: root, TOKEN: 'leak' };
    const running = run('/bin/sh', ['-c', script, 'agent-browser', ...args], { env });
    /** The first words on its error output. */
    const said = once(running.child.stderr ?? process.stderr, 'data');
    const result = await running.then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      (error: unknown) => {
        const { code, stdout, stderr } = error as { code: number; stdout: string; stderr: string };
        return { code, stdout, stderr };
      },
    );
    await new Promise((resolve) => runtime.close(resolve));
    return { ...result, heard };
  }

  it('hands its commands on, without the variables of the turn', async () => {
    const snapshot = await command('4455', 'snapshot', '-i');
    expect(snapshot).toMatchObject({ code: 0, stdout: '2:snapshot -i:\n' });
    expect(snapshot.heard).toEqual([{ kind: 'use', text: '' }]);
    const url = 'https://example.test/?a=1&b=it\'s "2"';
    // Nothing is left to do where the browser took it.
    expect(await command('opened', 'open-link', url)).toMatchObject({ code: 0, stdout: '', stderr: '' });
    const link = await command('4455', 'open-link', url);
    expect(link).toMatchObject({ code: 0, stdout: `3:tab new ${url}:\n` });
    expect(link.heard).toEqual([{ kind: 'open', text: url }]);
  });

  it('says what it waits for, and nothing when it does not wait', async () => {
    // With the browser only after it said that it waits.
    const late = async (said: Promise<unknown>) => {
      await said;
      return '4455';
    };
    expect(await command(late, 'snapshot')).toMatchObject({
      code: 0,
      stdout: '1:snapshot:\n',
      stderr: expect.stringMatching(/^Waiting for the browser.*not stuck/) as string,
    });
    expect(await command('4455', 'snapshot')).toMatchObject({ code: 0, stderr: '' });
  });

  it('says what an agent can do about each other answer', async () => {
    expect(await command('held', 'snapshot')).toMatchObject({
      code: 75,
      stderr: expect.stringMatching(/A person is using/) as string,
    });
    expect(await command('held', 'ask-person', 'Sign in')).toMatchObject({
      code: 75,
      stderr: expect.stringMatching(/not done yet/) as string,
    });
    expect(await command('starting', 'snapshot')).toMatchObject({
      code: 75,
      stderr: expect.stringMatching(/still being prepared/) as string,
    });
    const done = await command('done', 'ask-person', 'Sign', 'in');
    expect(done).toMatchObject({ code: 0, heard: [{ kind: 'ask', text: 'Sign in' }] });
    expect(await command('off', 'snapshot')).toMatchObject({
      code: 1,
      stderr: expect.stringMatching(/do not let agents/) as string,
    });
    expect(await command('', 'snapshot')).toMatchObject({
      code: 69,
      stderr: expect.stringMatching(/unavailable/) as string,
    });
    expect(await command('4455', 'ask-person')).toMatchObject({ code: 2, heard: [] });
  });
});

describe('the command for the agent', () => {
  const own = () => readFile(join(root, 'commands/agent-browser'), 'utf8');
  async function prepare(desktop: 'on_demand' | 'off') {
    // What needs root, or stays.
    await tool('install', 'for last; do :; done; mkdir -p "$last"');
    for (const name of ['chown', 'mkfifo', 'setsid']) await tool(name, 'exit 0');
    await mkdir(join(root, 'commands'));
    await writeFile(join(root, 'commands/agent-browser'), 'that of the image');
    const script = `${PREPARE_DESKTOP}\nprepare_desktop`.replaceAll('/opt/yoke', join(root, 'opt'));
    const places = { DESKTOP_DIR: join(root, 'run'), COMMANDS: join(root, 'commands'), node_home: '/node' };
    await run('/bin/sh', ['-euc', script], {
      env: { ...desktopEnv({ desktop }), ...places, PATH: join(root, 'tools') },
    });
  }

  it('is there where a desktop can be', async () => {
    await prepare('on_demand');
    expect(await own()).toContain('Session browser unavailable');
    expect(await readlink(join(root, 'commands/xdg-open'))).toBe(join(root, 'run/user/open'));
  });

  it('leaves the one of an image alone where there can be no desktop', async () => {
    await rm(join(root, 'tools/apt-get'));
    await prepare('on_demand');
    expect(await readFile(join(root, 'run/state'), 'utf8')).toBe('failed unsupported_system\n');
    await expect(readlink(join(root, 'commands/xdg-open'))).rejects.toThrow();
    expect(await own()).toBe('that of the image');
  });

  it('leaves it alone where the desktop is off', async () => {
    await prepare('off');
    expect(await own()).toBe('that of the image');
  });
});

describe('the installer of a desktop', () => {
  it('does nothing until it is asked, then installs the screen and the browser', async () => {
    await start('on_demand');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await asked()).toBe('');
    await ask();
    await stateIs('ready');
    await vi.waitFor(() => {
      expect(installer?.exitCode).toBe(0);
    }, 5_000);
    expect(await asked()).toMatch(/tigervnc-standalone-server tigervnc-common jwm xterm/);
    // This one has no Chromium of its own.
    expect(await asked()).toMatch(/install .*\/chrome\.deb/);
    expect(await browser()).toBe(`ready chromium ${join(root, 'tools/google-chrome-stable')}\n`);
    expect(await readFile(join(root, 'etc/default/google-chrome'), 'utf8')).toBe('repo_add_once="false"\n');
    expect(JSON.parse(await readFile(join(root, 'etc/opt/chrome', POLICY), 'utf8'))).toMatchObject({
      RestoreOnStartup: 1,
    });
    expect((await run(join(root, 'home/agent-browser'))).stdout).toBe('controller\n');
    await expect(readFile(join(root, 'tools/firefox'))).rejects.toThrow();
  });

  it('takes the Chromium of a distribution that has one', async () => {
    await tool('apt-cache', '[ "$2" = chromium ] && echo "Version: 156.0-1~deb13u1"');
    await start('always');
    await installed();
    expect(await browser()).toBe(`ready chromium ${join(root, 'tools/chromium')}\n`);
    expect(await asked()).not.toMatch(/chrome\.deb|libgtk/);
  });

  it('does not take a package that only leads to a snap', async () => {
    await tool('apt-cache', '[ "$2" = chromium ] && echo "Version: 2:1snap1-0ubuntu2"');
    await start('always');
    await installed();
    expect(await browser()).toBe(`ready chromium ${join(root, 'tools/google-chrome-stable')}\n`);
  });

  it('never goes without the sandbox, and takes Firefox where that does not start', async () => {
    await writeFile(
      join(root, 'pack/chromium'),
      `#!/bin/sh\necho "$*" >>${root}/trials\necho 'No usable sandbox!' >&2\nexit 133\n`,
    );
    await start('always');
    await installed();
    expect(await browser()).toBe('ready firefox firefox\n');
    expect((await run(join(root, 'tools/firefox'))).stdout).toBe('browser\n');
    expect(await asked()).toMatch(/purge -y google-chrome-stable/);
    const trials = await readFile(join(root, 'trials'), 'utf8');
    expect(trials).toContain('--headless');
    expect(trials).not.toContain('sandbox');
  });

  it('leaves a machine the Firefox that it has, with the sign-ins in its profile', async () => {
    await mkdir(join(root, 'home/firefox'));
    await writeFile(join(root, 'home/firefox/firefox'), '', { mode: 0o755 });
    await tool('firefox', 'echo Mozilla Firefox 153.9.0esr');
    await start('always');
    await installed();
    expect(await browser()).toBe('ready firefox firefox\n');
    expect(await asked()).not.toMatch(/chrom/);
  });

  it('rejects a corrupted controller without launching another browser', async () => {
    await tool('firefox', 'echo Mozilla Firefox 153.9.0esr');
    await start('on_demand');
    archive = Buffer.from('wrong bytes');
    await ask();
    await stateIs('ready');
    await vi.waitFor(async () => {
      expect(await readFile(join(root, 'run/browser'), 'utf8')).toBe('failed\n');
    });
    await expect(readFile(join(root, 'home/agent-browser'))).rejects.toThrow();
  });

  it('starts by itself where the profile wants a desktop from the start', async () => {
    await start('always');
    await stateIs('ready');
  });

  it('can be asked again after it failed', async () => {
    await writeFile(join(root, 'broken'), '');
    await start('on_demand');
    await ask();
    await stateIs('failed install_failed');
    await rm(join(root, 'broken'));
    await ask();
    await stateIs('ready');
  });

  it('leaves a small disk alone', async () => {
    await tool('df', 'echo header; echo "disk 9 9 1000 99% /"');
    await start('on_demand');
    await ask();
    await stateIs('failed no_space');
    expect(await asked()).toBe('');
  });

  it('shows the screen without a browser whose checksum is wrong', async () => {
    await start('on_demand', '0'.repeat(64));
    await ask();
    await stateIs('ready');
    await vi.waitFor(async () => {
      expect(await asked()).toMatch(/libgtk-3-0/);
    }, 5_000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect(readFile(join(root, 'tools/firefox'))).rejects.toThrow();
  });
});
