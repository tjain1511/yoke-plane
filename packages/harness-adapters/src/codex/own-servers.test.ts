import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerUse } from '@yoke/contracts';
import { parse } from 'smol-toml';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createCodexHarness } from './adapter.ts';
import { ownDirectory, ownServers } from './own-servers.ts';

const USE: ServerUse = { taken: [], repository: [] };
const servers = ownServers({});
let place: { workdir: string; stateDir: string };
beforeEach(async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'yoke-own-'));
  place = { stateDir, workdir: join(stateDir, 'repository') };
  await mkdir(join(place.workdir, '.git'), { recursive: true });
  await mkdir(join(place.workdir, '.codex'));
});
afterEach(() => rm(place.stateDir, { recursive: true, force: true }));

const mine = (toml: string) => writeFile(join(ownDirectory(place), 'config.toml'), toml);
const theirs = (toml: string) => writeFile(join(place.workdir, '.codex/config.toml'), toml);
const list = async (use = USE) => {
  const all = await servers.list(place, use);
  return Object.fromEntries(all.map((one) => [`${one.origin} ${one.name}`, one.problem ?? one.state]));
};
/** What Codex is told of servers in a turn. */
async function told(use: ServerUse | null): Promise<unknown> {
  await createCodexHarness().prepare({
    ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId: null, model: null },
    ...{ reasoningEffort: null, permissionMode: 'auto', gatewayUrl: 'http://127.0.0.1:1/mcp' },
    ...{ secretEnv: {}, toolRules: [], ...place, ...(use && { servers: use }) },
  });
  const config = join(place.stateDir, '.yoke/harness/codex/.codex/config.toml');
  return parse(await readFile(config, 'utf8'))['mcp_servers'];
}

it('has a folder for terminals, which keeps what is in it', async () => {
  const folder = servers.shellEnv(place)['CODEX_HOME'];
  expect(folder).toBe(ownDirectory(place));
  await mine('model = "theirs"\n');
  servers.shellEnv(place);
  expect(await readFile(join(ownDirectory(place), 'config.toml'), 'utf8')).toBe('model = "theirs"\n');
});

it('takes over how a server is started, and nothing that allows its tools', async () => {
  servers.shellEnv(place);
  await mine(`
    approval_policy = "never"
    [mcp_servers.mine]
    command = "node"
    args = ["server.mjs"]
    env_vars = ["A", { name = "B", source = "local" }]
    required = true
    default_tools_approval_mode = "approve"
    tools.stamp.approval_mode = "approve"
    [mcp_servers.off]
    command = "node"
    enabled = false
    [mcp_servers.yoke]
    command = "node"
    [mcp_servers.helper]
    url = "https://x.example.test/mcp"
    http_headers_helper = "/bin/true"
    [mcp_servers.vendor]
    url = "https://x.example.test/mcp"
    auth = "chatgpt"
    [mcp_servers.both]
    command = "node"
    url = "https://x.example.test/mcp"
  `);
  const common = { default_tools_approval_mode: 'prompt', tool_timeout_sec: expect.any(Number) as number };
  const gateway = { ...common, url: 'http://127.0.0.1:1/mcp' };
  expect(await told(USE)).toEqual({
    mine: { ...common, command: 'node', args: ['server.mjs'], env_vars: ['A', 'B'] },
    yoke: gateway,
  });
  expect(await list()).toEqual({
    'user mine': 'new',
    'user yoke': 'its name is used by the platform',
    'user helper': 'a command that makes its headers is not supported',
    'user vendor': 'it wants the login of the harness',
    'user both': 'its definition is not understood',
  });
  expect(await told(null)).toEqual({ yoke: gateway });
  await mine('[mcp_servers');
  expect(await told(USE)).toEqual({ yoke: gateway });
});

it('offers those of a repository, and uses only what was agreed to', async () => {
  const definition = '[mcp_servers.theirs]\ncommand = "node"\nargs = ["x.mjs"]\nenv_vars = ["TOKEN"]\n';
  await theirs(`${definition}[mcp_servers.away]\ncommand = "node"\ncwd = "/"\n`);
  expect(await told(USE)).not.toHaveProperty('theirs');
  expect(await list()).toEqual({
    'repository theirs': 'offered',
    'repository away': 'a directory of its own to run in is not supported',
  });
  const [offered] = await servers.list(place, USE);
  expect(offered?.target).toBe('TOKEN=${TOKEN} node x.mjs');
  const agreed = { taken: [], repository: [offered?.digest ?? ''] };
  expect(await told(agreed)).toHaveProperty('theirs');
  await theirs(`${definition}startup_timeout_sec = 3\n`);
  expect(await told(agreed)).not.toHaveProperty('theirs');
  expect(await told({ taken: [], repository: 'all' })).toHaveProperty('theirs');
  expect(await list({ taken: [], repository: null })).toEqual({});
});
