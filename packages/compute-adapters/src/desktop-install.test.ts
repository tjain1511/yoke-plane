import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DESKTOP_INSTALLER, desktopEnv, PREPARE_DESKTOP } from './desktop-install.ts';

const run = promisify(execFile);

let root: string;
let server: Server;
let url: string;
let archive: Buffer;
let installer: ChildProcess | undefined;

/** All that the installer finds, so that nothing of the image of the tests counts. */
const NEEDED = 'awk cat chmod cp curl date grep id ln mkdir mktemp mv rm sh sha256sum tail uname wget'.split(
  ' ',
);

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
case "$*" in *tigervnc*) for name in Xvnc jwm xterm; do printf '#!/bin/sh\\n' >${root}/tools/$name; chmod +x ${root}/tools/$name; done;; esac`,
  );
  await writeFile(join(root, 'pack/firefox/firefox'), '#!/bin/sh\necho browser\n');
  await chmod(join(root, 'pack/firefox/firefox'), 0o755);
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
  if (installer?.exitCode === null) {
    const exited = once(installer, 'exit');
    installer.kill('SIGKILL');
    await exited;
  }
  installer = undefined;
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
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
  installer = spawn('/bin/sh', [join(root, 'install.sh'), join(root, 'run'), mode, '1.2.3', url, sum, sum], {
    env: {
      YOKE_DESKTOP_HOME: join(root, 'home'),
      YOKE_DESKTOP_LINKS: join(root, 'tools'),
      PATH: join(root, 'tools'),
    },
    stdio: 'ignore',
  });
}
const state = () => readFile(join(root, 'run/state'), 'utf8').catch(() => '');
const asked = () => readFile(join(root, 'asked'), 'utf8').catch(() => '');
const ask = () => writeFile(join(root, 'run/request'), 'desktop\n');
const stateIs = (wanted: string) =>
  vi.waitFor(async () => {
    expect(await state()).toBe(`${wanted}\n`);
  }, 5_000);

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
  });

  it('leaves the one of an image alone where there can be no desktop', async () => {
    await rm(join(root, 'tools/apt-get'));
    await prepare('on_demand');
    expect(await readFile(join(root, 'run/state'), 'utf8')).toBe('failed unsupported_system\n');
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
    expect((await run(join(root, 'tools/firefox'))).stdout).toBe('browser\n');
    expect((await run(join(root, 'home/agent-browser'))).stdout).toBe('controller\n');
    expect(await readFile(join(root, 'run/browser'), 'utf8')).toBe('ready\n');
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
