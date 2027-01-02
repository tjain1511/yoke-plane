import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { antigravityEnv, INSTALL_ANTIGRAVITY } from './bootstrap.ts';
import { ANTIGRAVITY_RELEASES, MACHINE_SETTINGS } from './machine-settings.ts';

const run = promisify(execFile);
/** What the script printed. The error's message will not do: it repeats the whole script. */
const says = (reason: RegExp) => ({ stderr: expect.stringMatching(reason) as unknown });
const SCRIPT = `
set -eu
now() { date +%s; }
report() { echo "timing $1"; }
fail() { echo "$1" >&2; exit 1; }
${INSTALL_ANTIGRAVITY}
install_antigravity
`;

let root: string;
let server: Server;
let url: string;
const files = new Map<string, Buffer>();
let asked: string[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'agy-install-'));
  for (const directory of ['bin', 'state', 'work', 'tools', 'pack']) await mkdir(join(root, directory));
  // The tests also run where the C library is musl.
  await tool('ldd', 'echo "ldd (Debian GLIBC 2.41) 2.41"');
  asked = [];
  files.clear();
  server = createServer((request, response) => {
    const path = request.url ?? '';
    asked.push(path);
    const file = files.get(path);
    response.writeHead(file ? 200 : 404).end(file);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
});

async function tool(name: string, script: string) {
  await writeFile(join(root, 'tools', name), `#!/bin/sh\n${script}\n`);
  await chmod(join(root, 'tools', name), 0o755);
}
async function archive(): Promise<{ content: Buffer; sha512: string }> {
  await writeFile(join(root, 'pack/antigravity'), '#!/bin/sh\necho 9.9.9\n');
  await run('tar', ['-czf', join(root, 'agy.tar.gz'), '-C', join(root, 'pack'), 'antigravity']);
  const content = await readFile(join(root, 'agy.tar.gz'));
  return { content, sha512: createHash('sha512').update(content).digest('hex') };
}
const install = (version: string, env: Record<string, string> = {}) =>
  run('sh', ['-c', SCRIPT], {
    env: {
      ...antigravityEnv(version),
      AGY_DOWNLOADS: `${url}/cli`,
      AGY_MANIFESTS: `${url}/manifests`,
      AGY_BIN: join(root, 'bin'),
      AGY_STATE: join(root, 'state'),
      AGY_WORK: join(root, 'work'),
      PATH: `${join(root, 'tools')}:${process.env['PATH'] ?? ''}`,
      ...env,
    },
  });

const [platform, folder] =
  process.arch === 'x64'
    ? ['linux_amd64', 'linux-x64/cli_linux_x64']
    : ['linux_arm64', 'linux-arm/cli_linux_arm64'];

describe('installing Antigravity on a machine', () => {
  it('takes a known version from its own address, checks it, and does it once', async () => {
    const { content, sha512 } = await archive();
    files.set(`/cli/9.9.9-42/${folder}.tar.gz`, content);
    const known = { AGY_BUILD: '42', AGY_SHA_X64: sha512, AGY_SHA_ARM64: sha512 };
    expect((await install('9.9.9', known)).stdout).toBe('timing harness:antigravity@9.9.9\n');
    expect((await run(join(root, 'bin/agy'))).stdout).toBe('9.9.9\n');
    expect(await readdir(join(root, 'work'))).toEqual([]);
    expect((await install('9.9.9', known)).stdout).toBe('');
    expect(asked).toEqual([`/cli/9.9.9-42/${folder}.tar.gz`]);
  });

  it('refuses a download with another checksum', async () => {
    files.set(`/cli/9.9.9-42/${folder}.tar.gz`, (await archive()).content);
    const wrong = '0'.repeat(128);
    const installing = install('9.9.9', { AGY_BUILD: '42', AGY_SHA_X64: wrong, AGY_SHA_ARM64: wrong });
    await expect(installing).rejects.toMatchObject(says(/wrong checksum/));
    expect(await readdir(join(root, 'bin'))).toEqual([]);
  });

  it('takes another version only while Google’s manifest names it', async () => {
    const { content, sha512 } = await archive();
    files.set('/cli/7/x.tar.gz', content);
    const manifest = (changes: object = {}) =>
      files.set(
        `/manifests/${platform}.json`,
        Buffer.from(JSON.stringify({ version: '9.9.9', url: `${url}/cli/7/x.tar.gz`, sha512, ...changes })),
      );
    manifest();
    await expect(install('9.9.8')).rejects.toMatchObject(
      says(/9\.9\.8 cannot be installed.*Google serves 9\.9\.9/),
    );
    manifest({ url: 'https://downloads.example.test/x.tar.gz' });
    await expect(install('9.9.9')).rejects.toMatchObject(says(/unexpected address/));
    manifest();
    expect((await install('9.9.9')).stdout).toContain('harness:antigravity@9.9.9');
  });

  it('takes whatever Google’s manifest names when asked for the latest, once', async () => {
    const { content, sha512 } = await archive();
    files.set('/cli/7/x.tar.gz', content);
    const manifest = { version: '9.9.9', url: `${url}/cli/7/x.tar.gz`, sha512 };
    files.set(`/manifests/${platform}.json`, Buffer.from(JSON.stringify(manifest)));
    expect((await install('latest')).stdout).toBe('timing harness:antigravity@9.9.9\n');
    expect((await run(join(root, 'bin/agy'))).stdout).toBe('9.9.9\n');
    expect((await install('latest')).stdout).toBe('');
    expect(asked).toEqual([`/manifests/${platform}.json`, '/cli/7/x.tar.gz']);
  });

  it.each([
    [{ url: 'https://downloads.example.test/x.tar.gz' }, /unexpected address/],
    [{ sha512: '' }, /wrong checksum/],
    [{ sha512: undefined }, /wrong checksum/],
    [{ version: undefined }, /manifest names no version/],
  ])('refuses the latest when the manifest has %j', async (changes, reason) => {
    const { content, sha512 } = await archive();
    files.set('/cli/7/x.tar.gz', content);
    const manifest = { version: '9.9.9', url: `${url}/cli/7/x.tar.gz`, sha512, ...changes };
    files.set(`/manifests/${platform}.json`, Buffer.from(JSON.stringify(manifest)));
    await expect(install('latest')).rejects.toMatchObject(says(reason));
    expect(await readdir(join(root, 'bin'))).toEqual([]);
    expect(await readdir(join(root, 'state'))).toEqual([]);
  });

  it('says that it needs glibc', async () => {
    await tool('ldd', 'echo "musl libc (aarch64)" >&2; exit 1');
    await expect(install('1.6.6')).rejects.toMatchObject(says(/needs a Linux with glibc/));
    expect(asked).toEqual([]);
  });

  it('is asked for by a provider profile', () => {
    const harnesses = [{ kind: 'antigravity', version: '1.6.6' }];
    expect(MACHINE_SETTINGS.harnesses.parse(harnesses)).toEqual(harnesses);
  });

  it.each(['prod', 'harness-live'])('has the same release as the image %s', async (name) => {
    const image = await readFile(`deploy/containers/Containerfile.${name}`, 'utf8');
    const [version = '', build = ''] = /release=([\d.]+)-(\d+)/.exec(image)?.slice(1) ?? [];
    const release = ANTIGRAVITY_RELEASES[version];
    expect(release?.build).toBe(build);
    for (const sum of Object.values(release?.sha512 ?? {})) expect(image).toContain(sum);
  });
});
