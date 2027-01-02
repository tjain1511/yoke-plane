import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessAdapter } from '../adapter.ts';
import { CONFIG_FILE } from '../antigravity/connectors.ts';
import { createAntigravityHarness, createClaudeCodeHarness, createCodexHarness } from '../index.ts';
import { syntheticPlugin } from '../testing/plugin.ts';
import { harnessHome } from './home.ts';

interface Told {
  adapter: HarnessAdapter;
  /** What the CLI is told of servers, from its HOME. */
  file: string;
  read: (text: string) => unknown;
}
const json = (text: string): unknown => (JSON.parse(text) as { mcpServers: unknown }).mcpServers;
const HARNESSES: Record<string, Told> = {
  'claude-code': { adapter: createClaudeCodeHarness(), file: 'yoke-mcp.json', read: json },
  codex: {
    ...{ adapter: createCodexHarness(), file: '.codex/config.toml' },
    read: (text) => parse(text)['mcp_servers'],
  },
  antigravity: { adapter: createAntigravityHarness(), file: CONFIG_FILE, read: json },
};
const GATEWAY = 'http://127.0.0.1:1/mcp';

describe.each(Object.entries(HARNESSES))('%s', (kind, { adapter, file, read }) => {
  let workdir: string;
  beforeEach(async () => {
    workdir = await mkdtemp(join(tmpdir(), 'plugin-servers-'));
  });
  afterEach(() => rm(workdir, { recursive: true, force: true }));
  const told = async (plugins = [syntheticPlugin()]) => {
    await adapter.prepare({
      ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId: null, model: null, workdir },
      ...{ reasoningEffort: null, permissionMode: 'ask', gatewayUrl: GATEWAY, secretEnv: {}, toolRules: [] },
      plugins,
    });
    return read(await readFile(join(harnessHome({ workdir }, kind), file), 'utf8')) as Record<string, object>;
  };

  it('gets the programs of a plugin and the one gateway for its addresses, each turn anew', async () => {
    const servers = await told();
    expect(Object.keys(servers).sort()).toEqual(['plugin_demo_srv', 'yoke']);
    // Started through the platform, which takes the login out of the environment.
    expect(servers['plugin_demo_srv']).toMatchObject({
      command: process.execPath,
      args: [expect.stringMatching(/serve\.mjs$/), 'plugin_demo_srv'],
    });
    expect(Object.keys(await told([]))).toEqual(['yoke']);
  });

  it('gets no program of a plugin whose servers an administrator turned off', async () => {
    expect(Object.keys(await told([syntheticPlugin({ servers: [] })]))).toEqual(['yoke']);
  });
});
