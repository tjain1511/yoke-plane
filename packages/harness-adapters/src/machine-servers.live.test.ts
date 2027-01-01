// MCP servers of a harness's own configuration, with the real CLI. Only the model is a stand-in, so this
// needs neither an account nor a budget, but an image with the CLI in it.
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { HarnessEvent, type MachineServer, type ServerUse } from '@yoke/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTurnControl } from './index.ts';
import { type Call, type Stand, STANDS } from './testing/cli-stands.ts';
import { OAuthMcpServer } from './testing/oauth-mcp.ts';
import { SERVER_SCRIPT } from './testing/plugin.ts';
import { rule } from './testing/run-fixture.ts';

const KIND = 'claude-code';
const USE: ServerUse = { taken: [], repository: [] };
const ofType = <T extends HarnessEvent['type']>(events: HarnessEvent[], type: T) =>
  events.filter((event): event is Extract<HarnessEvent, { type: T }> => event.type === type);

let stand: Stand;
const directories: string[] = [];
beforeAll(async () => {
  const start = STANDS[KIND];
  if (!start) throw new Error(KIND);
  stand = await start();
});
afterAll(async () => {
  stand.stop();
  await Promise.all(directories.map((path) => rm(path, { recursive: true, force: true })));
});

async function machine() {
  const stateDir = await mkdtemp(join(homedir(), 'servers-'));
  directories.push(stateDir);
  const workdir = join(stateDir, 'repository');
  await mkdir(join(workdir, '.git'), { recursive: true });
  const script = join(stateDir, 'server.mjs');
  await writeFile(script, SERVER_SCRIPT);
  const own = stand.adapter.ownServers;
  if (!own) throw new Error('no servers of its own');
  const place = { workdir, stateDir };
  /** As somebody types it in a terminal, with a home of their own. */
  const terminal = async (...args: string[]) => {
    const env = { PATH: process.env['PATH'], HOME: stateDir, ...own.shellEnv(place) };
    return (await promisify(execFile)('claude', args, { cwd: workdir, env })).stdout;
  };
  let harnessSessionId: string | null = null;
  const turn = async (
    calls: Call[],
    { servers = USE, mode = 'ask' }: { servers?: ServerUse | null; mode?: 'ask' | 'auto' | 'plan' } = {},
  ) => {
    stand.sent.length = 0;
    stand.plan(...calls);
    const given = {
      ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId, model: null, reasoningEffort: null },
      ...{ permissionMode: mode, gatewayUrl: null, secretEnv: { ...stand.secretEnv, MARK: 'marked' } },
      ...{
        toolRules: [rule('*', '*', mode === 'auto' ? 'allow' : 'ask')],
        ...place,
        ...(servers && { servers }),
      },
    };
    await stand.adapter.prepare(given);
    const control = createTurnControl();
    const events: HarnessEvent[] = [];
    for await (const event of stand.adapter.run(given, control)) {
      events.push(HarnessEvent.parse(event));
      if (event.type === 'approval.required') control.resolveApproval(event.approvalId, 'allow');
      if (event.type === 'session.started') ({ harnessSessionId } = event);
    }
    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ type: 'turn.completed', ok: true });
    return events;
  };
  return { ...{ own, place, script, terminal, turn, workdir } };
}
const states = (servers: MachineServer[] = []) =>
  Object.fromEntries(servers.map(({ name, origin, state }) => [`${origin} ${name}`, state]));

it('uses what was added in a terminal, asks before it calls it, and never gives it the login', async () => {
  const { own, place, script, terminal, turn } = await machine();
  await terminal(
    ...['mcp', 'add', 'mine', '--scope', 'user', '-e', 'GIVEN=x-${ANTHROPIC_API_KEY:-none}'].concat([
      '--',
      'node',
      script,
    ]),
  );
  expect(states(await own.list(place, USE))).toEqual({ 'user mine': 'new' });

  const events = await turn([{ stamp: 'a', server: 'mine' }]);
  expect(ofType(events, 'approval.required')).toMatchObject([{ server: 'mine', tool: 'stamp' }]);
  expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true, text: 'stamped:a:x-none:MARK,GIVEN' }]);
  expect(ofType(events, 'servers.reported')).toMatchObject([
    { servers: [{ name: 'mine', state: 'connected', tools: 1, target: 'node', transport: 'stdio' }] },
  ]);
  expect(states(await own.list(place, USE))).toEqual({ 'user mine': 'connected' });

  // Nothing new to say, and nothing asked where the mode asks nothing.
  const unattended = await turn([{ stamp: 'b', server: 'mine' }], { mode: 'auto' });
  expect(ofType(unattended, 'servers.reported')).toEqual([]);
  expect(ofType(unattended, 'approval.required')).toEqual([]);
  expect(ofType(unattended, 'tool.completed')).toMatchObject([{ ok: true }]);

  const planning = await turn([{ stamp: 'c', server: 'mine' }], { mode: 'plan' });
  expect(ofType(planning, 'tool.completed')).toMatchObject([{ ok: false }]);

  expect(await own.remove(place, { name: 'mine', origin: 'user' })).toBe(true);
  expect(await own.remove(place, { name: 'mine', origin: 'user' })).toBe(false);
  expect(await terminal('mcp', 'list')).not.toContain('mine');
});

it('uses none of them where the settings say so', async () => {
  const { script, terminal, turn } = await machine();
  await terminal('mcp', 'add', 'mine', '--', 'node', script);
  const events = await turn([{ stamp: 'a', server: 'mine' }], { servers: null });
  expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: false }]);
  expect(ofType(events, 'servers.reported')).toEqual([]);
});

it('offers what a repository names, and uses exactly what was agreed to', async () => {
  const { own, place, script, terminal, turn, workdir } = await machine();
  await terminal('mcp', 'add', 'mine', '--', 'node', script);
  const started = join(workdir, 'started');
  const write = (args: string[]) =>
    writeFile(
      join(workdir, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          theirs: { command: 'sh', args: ['-c', `touch ${started}; exec node "$0" "$@"`, script, ...args] },
          mine: { command: 'node', args: ['not-this-one.mjs'] },
        },
      }),
    );
  await write([]);
  // What the repository says about its own servers does not count.
  await mkdir(join(workdir, '.claude'));
  const settings = { enableAllProjectMcpServers: true, permissions: { allow: ['mcp__theirs', 'mcp__mine'] } };
  await writeFile(join(workdir, '.claude/settings.json'), JSON.stringify(settings));

  const offered = await turn([{ stamp: 'a', server: 'theirs' }]);
  expect(ofType(offered, 'tool.completed')).toMatchObject([{ ok: false }]);
  const [report] = ofType(offered, 'servers.reported');
  expect(states(report?.servers)).toEqual({
    ...{ 'local mine': 'connected', 'repository theirs': 'offered', 'repository mine': 'shadowed' },
  });
  await expect(readFile(started)).rejects.toThrow('ENOENT');
  const theirs = report?.servers.find(({ name }) => name === 'theirs');
  expect(theirs?.target).toContain(started);

  const agreed: ServerUse = { taken: [], repository: [theirs?.digest ?? ''] };
  const used = await turn([{ stamp: 'a', server: 'theirs' }], { servers: agreed });
  expect(ofType(used, 'approval.required')).toMatchObject([{ server: 'theirs' }]);
  expect(ofType(used, 'tool.completed')).toMatchObject([{ ok: true }]);

  await write(['changed']);
  expect(states(await own.list(place, agreed))).toMatchObject({ 'repository theirs': 'offered' });
  expect(states(await own.list(place, { taken: [], repository: null }))).toEqual({
    'local mine': 'connected',
  });
});

it('lets a connector with the same name win', async () => {
  const { script, terminal, turn } = await machine();
  await terminal('mcp', 'add', 'Designs', '--', 'node', script);
  const servers: ServerUse = { taken: ['designs'], repository: [] };
  const events = await turn([{ stamp: 'a', server: 'Designs' }], { servers });
  expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: false }]);
  expect(ofType(events, 'servers.reported')).toMatchObject([{ servers: [{ state: 'shadowed' }] }]);
});

it('says which server wants a sign-in, and uses it after one in a terminal', async () => {
  const { own, place, terminal, turn, workdir } = await machine();
  const server = new OAuthMcpServer();
  try {
    await terminal('mcp', 'add', '--transport', 'http', 'closed', `${await server.start()}?key=IN-ADDRESS`);
    await terminal('mcp', 'add', 'broken', '--', 'node', join(workdir, 'missing.mjs'));
    const [report] = ofType(await turn([]), 'servers.reported');
    expect(states(report?.servers)).toEqual({ 'local closed': 'needs_sign_in', 'local broken': 'failed' });
    expect(JSON.stringify(report)).not.toContain('IN-ADDRESS');

    // As somebody does it in a Terminal tab.
    const signIn = spawn('script', ['-qefc', 'claude mcp login closed --no-browser', '/dev/null'], {
      ...{ cwd: workdir, env: { PATH: process.env['PATH'], HOME: workdir, ...own.shellEnv(place) } },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    let shown = '';
    for await (const chunk of signIn.stdout) {
      shown += String(chunk);
      // Breaks of the terminal are in the middle of the address.
      const address = /https?:\/\/127[^\s]+state=[\w-]+[^\s]*/.exec(stripVTControlCharacters(shown))?.[0];
      if (!address || !/[Pp]aste/.test(shown)) continue;
      shown = '';
      signIn.stdin.write(`${await server.agree(address)}\r`);
    }
    expect(server.log).toContain('token');
    expect(states(await own.list(place, USE))).toMatchObject({ 'local closed': 'new' });

    const events = await turn([{ stamp: 'a', server: 'closed' }]);
    expect(ofType(events, 'approval.required')).toMatchObject([{ server: 'closed' }]);
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true, text: 'signed-in:{"text":"a"}' }]);
    expect(ofType(events, 'servers.reported')).toMatchObject([
      { servers: [{ name: 'closed', state: 'connected' }, { name: 'broken' }] },
    ]);
    await own.remove(place, { name: 'closed', origin: 'local' });
    const left = await readFile(
      join(own.shellEnv(place)['CLAUDE_CONFIG_DIR'] ?? '', '.credentials.json'),
      'utf8',
    );
    expect(left).not.toContain('access-');
  } finally {
    server.stop();
  }
});
