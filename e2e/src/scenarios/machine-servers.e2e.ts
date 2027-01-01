import { AccessOpened, ConnectorDetail, MachineServersView } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { FIXTURE, setTokens, TOKENS } from '../support/marker.ts';
import { PROMPT, until } from '../support/settings.ts';
import { watchTerminal } from '../support/terminal.ts';

/** An MCP server that a person could have on their machine. */
const SERVER = `import { createInterface } from 'node:readline';
const say = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') say(id, { protocolVersion: params.protocolVersion, capabilities: {}, serverInfo: {} });
  if (method === 'tools/call') say(id, { content: [{ type: 'text', text: 'from the machine' }] });
});`;
const write = (path: string, content: string) =>
  `echo ${Buffer.from(content).toString('base64')} | base64 -d > "${path}"\r`;
const configured = (name: string) =>
  JSON.stringify({ mcpServers: { [name]: { command: 'node', args: ['/tmp/own-server.mjs'] } } });

it('uses a server that a person added in a terminal, and offers the one of a repository', async () => {
  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, 'hello');
  await conversation.answer(await conversation.firstTurn());

  const opened = await member.post(`${conversation.path}/access`, AccessOpened, { kind: 'terminal' });
  const { seen, type } = watchTerminal(member, opened);
  await until('the shell', PROMPT, () => seen.frames.some((frame) => frame.type === 'ready'));
  type(write('/tmp/own-server.mjs', SERVER));
  // Where the harness of a chat turn has its configuration: the terminal knows it.
  type(write('$FAKE_CONFIG_DIR/servers.json', configured('notes')));
  type(write('.mcp.json', configured('theirs')));
  type('echo "written-$((40 + 2))"\r');
  await until('the files', PROMPT, () => seen.text.includes('written-42'));

  const view = () => member.get(`${conversation.path}/machine-servers`, MachineServersView);
  const states = async () =>
    Object.fromEntries((await view()).servers.map(({ name, state }) => [name, state]));
  expect(await states()).toEqual({ notes: 'new', theirs: 'offered' });
  /** What a tool of a server said. */
  const call = async (server: string, tool = 'stamp') => {
    const turnId = await conversation.send(`/tool ${server} ${tool} {"marker":"m"}`);
    await conversation.answer(turnId);
    const { ok, text } = await conversation.stream.next(
      'tool.completed',
      PROMPT,
      (event) => event.turnId === turnId,
    );
    return ok ? text : 'failed';
  };
  expect(await call('notes')).toBe('from the machine');

  // The one of the repository is told about, and not there until its owner wants it.
  const { servers, news } = await conversation.stream.next('servers.changed', PROMPT);
  expect(news).toEqual(['theirs']);
  expect(await call('theirs')).toBe('failed');
  const digests = servers.filter(({ name }) => name === 'theirs').map(({ digest }) => digest);
  const enable = { ...post({ digests, enabled: true }), method: 'PUT' };
  expect((await member.call(`${conversation.path}/repository-servers`, enable)).status).toBe(204);
  expect(await call('theirs')).toBe('from the machine');

  // A connector of the session with the same name wins, and the person is told.
  await setTokens();
  const { id } = await member.post(`${ORG}/connectors`, ConnectorDetail, {
    ...{ name: 'notes', displayName: 'Notes', scope: 'personal', transport: 'http', url: `${FIXTURE}/mcp` },
    ...{ auth: 'bearer_token', policy: { defaultEffect: 'allow', allowReadOnly: false, locked: false } },
  });
  const credential = { ...post({ credential: TOKENS.member }), method: 'PUT' };
  expect((await member.call(`${ORG}/connectors/${id}/credential`, credential)).status).toBe(200);
  const choice = { ...post({ connectorIds: [id] }), method: 'PUT' };
  expect((await member.call(`${conversation.path}/connectors`, choice)).status).toBeLessThan(300);
  expect(await call('yoke', 'notes__whoami_marker')).toBe('marker:member:m');
  expect(await call('notes')).toBe('failed');
  expect(await states()).toEqual({ notes: 'shadowed', theirs: 'connected' });
});
