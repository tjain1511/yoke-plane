import { ConnectorDetail, FoundPlugins, PluginView, PutSessionPlugins } from '@yoke/contracts';
import { beforeAll, describe, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { FIXTURE, setTokens, TOKENS } from '../support/marker.ts';
import { PROMPT } from '../support/settings.ts';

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
        output: 'marker-start',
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

  it('bring a connector for a server with an address, which goes only with the plugin', async () => {
    await setTokens();
    const url = `${FIXTURE}/mcp`;
    const id = await add('e2e-far', { '.mcp.json': JSON.stringify({ mcpServers: { far: { url } } }) });
    // It is there with the plugin. This server wants a token, which its address does not say.
    const { servers } = await member.get(`${ORG}/plugins/${id}`, PluginView);
    expect(servers).toMatchObject([{ name: 'far', place: 'connector' }]);
    expect(servers[0]?.connector).not.toBeNull();
    const connector = await member.post(`${ORG}/connectors`, ConnectorDetail, {
      ...{ name: 'e2e-far', displayName: 'Far', scope: 'personal', transport: 'http', url },
      ...{ auth: 'bearer_token', plugin: { id, server: 'far', replace: true } },
      policy: { defaultEffect: 'allow', allowReadOnly: false, locked: false },
    });
    const conversation = await Conversation.start(member, 'hello', { pluginIds: [id] });
    await conversation.answer(await conversation.firstTurn());
    const call = async (marker: string) => {
      const turnId = await conversation.send(`/tool yoke e2e-far__whoami_marker {"marker":"${marker}"}`);
      await conversation.answer(turnId);
      const ofTurn = (event: { turnId: string }) => event.turnId === turnId;
      const { text, error } = await conversation.stream.next('tool.completed', PROMPT, ofTurn);
      return text ?? error ?? '';
    };
    // Without a credential it is refused, as with every other connector.
    expect(await call('early')).toMatch(/no credential/);
    const path = `${ORG}/connectors/${connector.id}`;
    const put = { method: 'PUT', body: { credential: TOKENS.member } };
    expect((await member.call(`${path}/credential`, put)).status).toBe(200);
    expect(await call('one')).toBe('marker:member:one');

    // Nobody can take it away while the plugin is there.
    const without = { method: 'PUT', body: { connectorIds: [] } };
    const locked = await member.call(`${conversation.path}/connectors`, without);
    expect(locked.status).toBe(409);
    expect(locked.body).toMatchObject({ error: { details: { reason: 'required_by_plugin' } } });
    expect((await member.call(path, { method: 'DELETE' })).status).toBe(409);

    const none = PutSessionPlugins.parse({ pluginIds: [] });
    await member.call(`${conversation.path}/plugins`, { method: 'PUT', body: none });
    expect(await call('two')).not.toContain('marker:member:two');
    expect((await member.call(`${ORG}/plugins/${id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await member.call(path)).status).toBe(404);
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
