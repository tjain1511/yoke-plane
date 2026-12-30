import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { INSTALL_PACKAGES, packagesEnv } from './bootstrap.ts';

const run = promisify(execFile);
/** What the script printed. The error's message will not do: it repeats the whole script. */
const says = (reason: RegExp) => ({ stderr: expect.stringMatching(reason) as unknown });
const SCRIPT = `
set -eu
now() { date +%s; }
report() { echo "timing $1 $(($(now) - $2))"; }
fail() { echo "$1" >&2; exit 1; }
${INSTALL_PACKAGES}
install_packages
`;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'packages-install-'));
  for (const directory of ['prefix', 'state', 'tools']) await mkdir(join(root, directory));
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** A stand-in that notes what it was asked for and then runs `script`, with the package's folder in `$folder`. */
async function npm(script: string) {
  const file = join(root, 'tools/npm');
  await writeFile(
    file,
    `#!/bin/sh
echo "$*" >> "${root}/asked"
for spec; do :; done
folder="${root}/prefix/lib/node_modules/\${spec%@*}"
mkdir -p "$folder"
${script}
`,
  );
  await chmod(file, 0o755);
}
const writes = (version: string) => `echo '{"name":"x","version":"${version}"}' > "$folder/package.json"`;
const asked = async () => (await readFile(join(root, 'asked'), 'utf8')).trimEnd().split('\n');
const install = (...harnesses: Parameters<typeof packagesEnv>[0]) =>
  run('sh', ['-c', SCRIPT], {
    env: {
      ...packagesEnv(harnesses),
      HARNESS_PREFIX: join(root, 'prefix'),
      HARNESS_STATE: join(root, 'state'),
      PATH: `${join(root, 'tools')}:${process.env['PATH'] ?? ''}`,
    },
  });

it('installs the latest release once and reports its version', async () => {
  await npm(writes('9.9.9'));
  const codex = { kind: 'codex', version: 'latest' } as const;
  expect((await install(codex)).stdout).toMatch(/^timing harness:@openai\/codex@9\.9\.9 \d+\n$/);
  // A newer release does not matter to a machine that is started again.
  await npm(writes('9.9.10'));
  expect((await install(codex)).stdout).toBe('');
  expect(await asked()).toEqual([expect.stringMatching(/ @openai\/codex@latest$/)]);
});

it('installs exact versions, and leaves Antigravity to its own function', async () => {
  await npm(writes('1.2.3'));
  const { stdout } = await install(
    { kind: 'claude-code', version: '1.2.3' },
    { kind: 'antigravity', version: 'latest' },
    { kind: 'codex', version: '1.2.3' },
  );
  expect(stdout).toMatch(
    /^timing harness:@anthropic-ai\/claude-code@1\.2\.3 \d+\ntiming harness:@openai\/codex@1\.2\.3 \d+\n$/,
  );
  expect(await asked()).toHaveLength(2);
});

it('fails when npm fails, and tries again at the next start', async () => {
  await npm('exit 1');
  const codex = { kind: 'codex', version: 'latest' } as const;
  await expect(install(codex)).rejects.toMatchObject(says(/could not install @openai\/codex@latest/));
  expect(await readdir(join(root, 'state'))).toEqual([]);
  await npm(writes('9.9.9'));
  expect((await install(codex)).stdout).toContain('harness:@openai/codex@9.9.9');
});

it.each(['latest', '1.2.3'])(
  'reports %s as requested when the installed version cannot be read',
  async (version) => {
    await npm('');
    const codex = { kind: 'codex', version } as const;
    expect((await install(codex)).stdout).toMatch(
      new RegExp(`^timing harness:@openai/codex@${version} \\d+\n$`),
    );
    expect((await install(codex)).stdout).toBe('');
    expect(await asked()).toHaveLength(1);
  },
);
