import { FoundPlugins, PluginView } from '@yoke/contracts';
import { beforeAll, describe, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';

let member: Browser;
let member2: Browser;
beforeAll(async () => {
  [member, member2] = await Promise.all([Browser.signIn('member'), Browser.signIn('member2')]);
});

/** An MCP server with one tool, without any package. */
const SERVER = `import { createInterface } from 'node:readline';
const say = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize')
    say(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'e2e', version: '1' } });
  else if (method === 'tools/list')
    say(id, { tools: [{ name: 'stamp', inputSchema: { type: 'object' } }] });
  else if (method === 'tools/call') say(id, { content: [{ type: 'text', text: 'stamped ' + params.arguments.text }] });
  else say(id, {});
});
`;
const hook = (command: string, matcher?: string) => [{ matcher, hooks: [{ type: 'command', command }] }];
const FILES: Record<string, string> = {
  '.claude-plugin/plugin.json': JSON.stringify({ name: 'e2e', description: 'Synthetic', version: '1' }),
  'skills/tidy/SKILL.md': '---\nname: tidy\ndescription: Synthetic tidying.\n---\nTidy with marker-skill.',
  'commands/do.md': '---\ndescription: Does it.\nargument-hint: <what>\n---\n/$ARGUMENTS',
  'hooks/hooks.json': JSON.stringify({
    hooks: {
      SessionStart: hook('"${CLAUDE_PLUGIN_ROOT}/hooks/start.sh"'),
      PreToolUse: hook('echo marker-refused >&2; exit 2', '.*forbidden.*'),
    },
  }),
  'hooks/start.sh': '#!/bin/sh\necho marker-start\n',
  '.mcp.json': JSON.stringify({
    mcpServers: { srv: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.mjs'] } },
  }),
  'server.mjs': SERVER,
};
const upload = (files: Record<string, string>) => ({
  files: Object.entries(files).map(([path, text]) => ({
    ...{ path, executable: text.startsWith('#!') },
    content: Buffer.from(text).toString('base64'),
  })),
});

async function add(name: string, files: Record<string, string>): Promise<string> {
  const { items } = await member.post(`${ORG}/plugins/read`, FoundPlugins, upload(files));
  const { id } = await member.post(`${ORG}/plugins`, PluginView, {
    ...{ from: 'upload', name, scope: 'personal', upload: upload(files) },
    acknowledge: items[0]?.contents?.runs ?? undefined,
  });
  return id;
}

describe('plugins (M20)', () => {
  it('bring their hooks, commands, skills and MCP servers to a session, and take all of it away again', async () => {
    const id = await add('e2e', FILES);
    const start = { pluginIds: [id], permissionMode: 'auto' as const };
    const conversation = await Conversation.start(member, '/context', start);
    const { stream } = conversation;
    // The hook ran on the machine, before the message, and the agent got what it said.
    expect(await conversation.answer(await conversation.firstTurn())).toContain('marker-start');
    expect(stream.all('hook.ran')).toMatchObject([
      {
        plugin: 'e2e',
        event: 'SessionStart',
        ok: true,
        exitCode: 0,
        output: expect.stringContaining('marker-start'),
      },
    ]);

    expect(await conversation.ask('/e2e:do skill e2e:tidy')).toBe('Tidy with marker-skill.');
    expect(stream.all('command.used')).toMatchObject([{ command: 'e2e:do' }]);
    expect(stream.all('skill.used')).toMatchObject([{ skill: 'e2e:tidy' }]);
    expect(await conversation.ask('/tool plugin_e2e_srv stamp {"text":"marker-tool"}')).toContain(
      'stamped marker-tool',
    );

    const none = await member.call(`${conversation.path}/plugins`, {
      method: 'PUT',
      body: { pluginIds: [] },
    });
    expect(none.status, JSON.stringify(none.body)).toBe(200);
    expect(await conversation.ask('/skill e2e:tidy')).toBe('No skill e2e:tidy');
    expect(await conversation.ask('/tool plugin_e2e_srv stamp {"text":"again"}')).not.toContain('stamped');
    expect(stream.all('hook.ran')).toHaveLength(1);
  });

  it('are stored only with a word about what they run, and belong to one person', async () => {
    const wish = { from: 'upload', name: 'e2e-silent', scope: 'personal', upload: upload(FILES) };
    const refused = await member.call(`${ORG}/plugins`, { method: 'POST', body: wish });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: { details: { reason: 'not_acknowledged' } } });
    const id = await add('e2e-own', { 'commands/one.md': 'One.' });
    expect((await member2.call(`${ORG}/plugins/${id}`)).status).toBe(404);
  });
});
