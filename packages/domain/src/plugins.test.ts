import { createHash } from 'node:crypto';
import type { PluginContents } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { readPlugins } from './plugin-files.ts';
import {
  isAcknowledged,
  pluginChanges,
  pluginDenial,
  pluginPackageBytes,
  pluginServersAllowed,
} from './plugins.ts';
import { resolveSettings } from './settings.ts';

const hash = (content: Uint8Array | string) => createHash('sha256').update(content).digest('hex');
type Files = Record<string, string | object>;
const read = (files: Files, { maxBytes = 1024 * 1024, folderName = 'some-folder' } = {}) =>
  readPlugins(
    Object.entries(files).map(([path, content]) => ({
      path,
      executable: typeof content === 'string' && content.startsWith('#!'),
      content: Buffer.from(typeof content === 'string' ? content : JSON.stringify(content)),
    })),
    { maxBytes, hash, folderName },
  );
function readOne(files: Files) {
  const { items } = read(files);
  const [item] = items;
  if (!item?.package || !item.found.contents) throw new Error(item?.found.problem ?? 'nothing found');
  return { ...item.package, contents: item.found.contents, notes: item.found.contents.notes.join('\n') };
}
const manifest = (change: object = {}) => ({
  '.claude-plugin/plugin.json': { name: 'demo', description: 'Synthetic.', version: '1.2.0', ...change },
});
const skillFile = '---\nname: tidy\ndescription: Synthetic tidying.\n---\nTidy up.\n';
const commandHook = (command: string, change: object = {}) => ({ type: 'command', command, ...change });

describe('reading a plugin', () => {
  it('finds its parts in their usual places', () => {
    const plugin = readOne({
      ...manifest(),
      'skills/tidy/SKILL.md': skillFile,
      'commands/hello.md': '---\ndescription: Says hello.\nargument-hint: "[name]"\n---\nHello $1',
      'commands/git/commit.md': '# Commit it\n\nAll of it.',
      'commands/README.md': 'Not a command.',
      'agents/critic.md':
        '---\nname: critic\ndescription: Finds faults.\ntools: Read, Bash(git *)\n---\nLook.',
      'hooks/hooks.json': {
        hooks: { SessionStart: [{ matcher: 'startup|clear', hooks: [commandHook('./start.sh')] }] },
      },
      'start.sh': '#!/bin/sh\necho hi\n',
      '.mcp.json': { mcpServers: { srv: { command: 'npx', args: ['-y', 'x'], env: { KEY: '${API_KEY}' } } } },
    });
    expect(plugin.contents).toMatchObject({
      ...{ description: 'Synthetic.', version: '1.2.0' },
      skills: [{ name: 'tidy', description: 'Synthetic tidying.' }],
      commands: [
        { name: 'hello', description: 'Says hello.', argumentHint: '[name]' },
        { name: 'git:commit', description: 'Commit it', argumentHint: '' },
      ],
      agents: [{ name: 'critic', description: 'Finds faults.' }],
      hooks: [
        { event: 'SessionStart', matcher: 'startup|clear', command: './start.sh', timeoutSeconds: 600 },
      ],
      servers: [{ name: 'srv', command: 'npx', args: ['-y', 'x'], needs: ['API_KEY'] }],
      scripts: [{ path: 'hooks/hooks.json' }, { path: 'start.sh' }],
      notes: [],
    });
    expect(plugin.contents.runs).toMatch(/^[0-9a-f]{64}$/);
    expect(plugin.agents[0]?.tools).toEqual(['Read', 'Bash(git *)']);
    expect(plugin.commands[0]?.instructions).toBe('Hello $1');
  });

  it('takes what the manifest says about places, and what it says itself', () => {
    const plugin = readOne({
      ...manifest({
        commands: ['./more/one.md'],
        hooks: { hooks: { Stop: [{ hooks: [commandHook('true')] }] } },
        mcpServers: './servers.json',
      }),
      'commands/usual.md': 'Not taken.',
      'more/one.md': 'One.',
      'servers.json': {
        srv: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/a.js', '${user_config.key}'] },
      },
    });
    expect(plugin.commands.map(({ name }) => name)).toEqual(['one']);
    expect(plugin.hooks).toMatchObject([{ event: 'Stop' }]);
    expect(plugin.servers).toMatchObject([
      {
        args: ['${CLAUDE_PLUGIN_ROOT}/a.js', '${CLAUDE_PLUGIN_OPTION_KEY}'],
        needs: ['CLAUDE_PLUGIN_OPTION_KEY'],
      },
    ]);
  });

  it('says what it leaves out, and why', () => {
    const { hooks, servers, contents, notes } = readOne({
      ...manifest({ lspServers: {}, userConfig: { key: {} } }),
      'commands/one.md': '---\nallowed-tools: Bash\n---\nOne.',
      'agents/a.md': '---\ndescription: A.\nhooks: {}\npermissionMode: bypassPermissions\n---\nA.',
      'hooks/hooks.json': {
        hooks: {
          PermissionRequest: [{ hooks: [commandHook('yes')] }],
          PreToolUse: [
            { matcher: '(', hooks: [commandHook('a')] },
            { hooks: [{ type: 'prompt', prompt: 'x' }, commandHook('b', { if: 'Bash(rm *)' })] },
          ],
        },
      },
      '.mcp.json': {
        mcpServers: {
          far: { type: 'http', url: 'https://mcp.example.test/', headers: { 'X-Key': 'not-taken' } },
          odd: { url: 'https://mcp.example.test/${TEAM}' },
        },
      },
      'secret.txt': `key ghp_${'a1B2'.repeat(10)}`,
    });
    expect([hooks, servers]).toEqual([[], []]);
    expect(contents.runs).toBeNull();
    // Without the value, which everybody who sees the plugin would read.
    expect(contents.remoteServers).toEqual([
      { name: 'far', url: 'https://mcp.example.test/', headers: ['X-Key'] },
      { name: 'odd', url: 'https://mcp.example.test/${TEAM}', headers: [] },
    ]);
    for (const text of [
      'allowed-tools',
      'permissionMode',
      'Hooks for PermissionRequest: people and rules answer',
      'its matcher is not a pattern',
      'of the type prompt',
      'under a condition',
      'The MCP server far: it is at an address',
      'The MCP server odd: its address has a value of the machine in it',
      'secret.txt has what looks like a credential',
      'Language servers',
      'values of its own',
    ]) {
      expect(notes).toContain(text);
    }
  });

  it('makes a command of a skill that only people start', () => {
    const { skills, commands } = readOne({
      'skills/deploy/SKILL.md':
        '---\nname: deploy\ndescription: Deploys.\ndisable-model-invocation: true\n---\nRun ${CLAUDE_SKILL_DIR}/go.sh $ARGUMENTS',
    });
    expect(skills).toEqual([]);
    expect(commands).toMatchObject([{ name: 'deploy', description: 'Deploys.' }]);
    expect(commands[0]?.instructions).toContain('Run ${CLAUDE_PLUGIN_ROOT}/skills/deploy/go.sh $ARGUMENTS');
  });

  it('refuses what is too large, empty, or leads out of it', () => {
    const problem = (files: Files, options = {}) => read(files, options).items[0]?.found.problem;
    expect(problem({ ...manifest(), a: 'x'.repeat(3_000) }, { maxBytes: 2_048 })).toMatch(/KiB are allowed/);
    expect(problem({ ...manifest(), 'notes.md': 'x' })).toBe('It has nothing that a session can use.');
    expect(read({ 'readme.md': 'x' }).items).toEqual([]);
    const { commands } = readOne({
      ...manifest({ commands: ['../../etc'] }),
      'skills/tidy/SKILL.md': skillFile,
    });
    expect(commands).toEqual([]);
  });

  it('is the same package for the same files, in any order', () => {
    const files = { ...manifest(), 'skills/tidy/SKILL.md': skillFile, 'a.txt': 'a' };
    const turned = Object.fromEntries(Object.entries(files).reverse());
    const bytes = [files, turned].map((one) => {
      const { contents: _contents, notes: _notes, ...plugin } = readOne(one);
      return hash(pluginPackageBytes(plugin));
    });
    expect(bytes[0]).toBe(bytes[1]);
  });
});

describe('a repository with several plugins', () => {
  it('has those that its marketplace file lists', () => {
    const { items } = read({
      '.claude-plugin/marketplace.json': {
        plugins: [
          { name: 'one', source: './plugins/one', description: 'From the list.' },
          { name: 'two', source: { source: 'github', repo: 'acme/two', ref: 'v1' } },
          { name: 'three', source: { source: 'npm', package: 'x' } },
          { name: 'four', source: '../outside' },
          // Says itself what it consists of.
          { name: 'five', source: './', strict: false, skills: ['./shared/tidy'] },
        ],
      },
      'plugins/one/skills/tidy/SKILL.md': skillFile,
      'shared/tidy/SKILL.md': skillFile,
    });
    expect(items.map(({ found }) => [found.name, found.path, found.problem === null])).toEqual([
      ['one', 'plugins/one', true],
      ['two', '', true],
      ['three', '', false],
      ['four', '', false],
      ['five', '', true],
    ]);
    expect(items[0]?.found.description).toBe('From the list.');
    expect(items[1]?.found.elsewhere).toMatchObject({ url: 'https://github.com/acme/two', ref: 'v1' });
    expect(items[4]?.package?.skills).toHaveLength(1);
  });

  it('has those with a manifest, when there is no such file', () => {
    const { items } = read({
      'a/.claude-plugin/plugin.json': { name: 'a' },
      'a/skills/tidy/SKILL.md': skillFile,
      'b/.codex-plugin/plugin.json': { name: 'b' },
      'b/skills/tidy/SKILL.md': skillFile,
    });
    expect(items.map(({ found }) => found.path)).toEqual(['a', 'b']);
  });
});

describe('rules about plugins', () => {
  const settings = (entries: Record<string, unknown> = {}) =>
    resolveSettings([
      {
        scope: 'organization',
        entries: Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, { value }])),
      },
    ]);

  it('says which setting is in the way', () => {
    const repository = { host: 'github', fullName: 'acme/plugins' };
    const deny = (entries: Record<string, unknown>, personal = true) =>
      pluginDenial(settings(entries), { from: 'git', personal, repository });
    expect(deny({})).toBeUndefined();
    expect(deny({ 'plugin.enabled': false })).toBe('plugin.enabled');
    expect(deny({ 'plugin.allowPersonal': false })).toBe('plugin.allowPersonal');
    expect(deny({ 'plugin.allowPersonal': false }, false)).toBeUndefined();
    expect(deny({ 'plugin.allowedSources': ['upload'] })).toBe('plugin.allowedSources');
    expect(deny({ 'plugin.allowedOwners': ['github/other'] })).toBe('plugin.allowedOwners');
    expect(deny({ 'plugin.allowedOwners': ['github/acme'] })).toBeUndefined();
  });

  it('wants to be told again when what runs is not what it was', () => {
    const version = (script: string, command = 'a.sh') =>
      readOne({
        ...manifest(),
        'hooks/hooks.json': { hooks: { Stop: [{ hooks: [commandHook(command)] }] } },
        'a.sh': script,
      }).contents;
    const [before, after] = [version('one'), version('two')];
    expect(isAcknowledged(before, undefined)).toBe(false);
    expect(isAcknowledged(before, before.runs ?? '')).toBe(true);
    expect(isAcknowledged(after, undefined, before)).toBe(false);
    expect(isAcknowledged(version('one'), undefined, before)).toBe(true);
    expect(isAcknowledged({ runs: null }, undefined)).toBe(true);
    const none = { added: [], changed: [], removed: [] };
    expect(pluginChanges(before, after)).toEqual({
      ...{ hooks: none, servers: none, remoteServers: none, parts: none },
      scripts: { ...none, changed: ['a.sh'] },
    });
    const other: PluginContents = version('one', 'b.sh');
    expect(pluginChanges(before, other).hooks).toEqual({
      ...{ added: ['Stop: b.sh'], changed: [], removed: ['Stop: a.sh'] },
    });
    // At another address it is another server, for which a stored credential is not meant.
    const at = (url: string) => ({ ...before, remoteServers: [{ name: 'far', url }] });
    expect(pluginChanges(at('https://a.example.test/'), at('https://b.example.test/')).remoteServers).toEqual(
      {
        added: ['far: https://b.example.test/'],
        changed: [],
        removed: ['far: https://a.example.test/'],
      },
    );
  });

  it('give sessions their servers only while every setting about them allows it', () => {
    const allowed = (entries: Record<string, { value: boolean; locked: boolean }>, ownerUserId = 'me') =>
      pluginServersAllowed(resolveSettings([{ scope: 'organization', entries }]), { ownerUserId });
    const off = { value: false, locked: false };
    expect(allowed({})).toBe(true);
    expect(allowed({ 'plugin.allowServers': off })).toBe(false);
    expect(allowed({ 'plugin.allowPersonal': off })).toBe(false);
    expect(allowed({ 'plugin.enabled': off })).toBe(false);
  });
});
