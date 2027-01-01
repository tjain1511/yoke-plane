// The MCP servers and connectors that Antigravity connects to itself (ADR 0053), with the real CLI. Only the
// model and the servers are stand-ins, so this needs an image with the CLI in it and no account.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import {
  HarnessEvent,
  harnessRedirectAddress,
  type MachineServer,
  type PermissionMode,
  type RemoteServer,
  type ServerOAuth,
  type ServerUse,
  type ToolRule,
  type TurnConnector,
} from '@yoke/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { antigravityServerSignIns as signIns } from './antigravity/server-sign-ins.ts';
import type { RenewConnector } from './cli/connectors.ts';
import { createAntigravityHarness, createTurnControl } from './index.ts';
import { KEY } from './testing/cli-stands.ts';
import { GeminiStub } from './testing/gemini-stub.ts';
import { MarkerServer } from './testing/marker-server.ts';
import { OAuthMcpServer } from './testing/oauth-mcp.ts';
import { SERVER_SCRIPT } from './testing/plugin.ts';
import { rule } from './testing/run-fixture.ts';

const ID = '018f0000-0000-7000-8000-000000000001';
const USE: ServerUse = { taken: [], repository: [] };
const CONFIG = '.gemini/config/mcp_config.json';
const SIGN_INS = '.gemini/antigravity-cli/mcp_oauth_tokens.json';
const SECRET = /(access|refresh)-[0-9a-f]{8}-/;
const ofType = <T extends HarnessEvent['type']>(events: HarnessEvent[], type: T) =>
  events.filter((event): event is Extract<HarnessEvent, { type: T }> => event.type === type);
const states = (servers: MachineServer[] = []) =>
  Object.fromEntries(servers.map(({ name, origin, state }) => [`${origin} ${name}`, state]));
const text = (path: string) => readFile(path, 'utf8').catch(() => '');

type Reply = GeminiStub['replies'][number];
const call = (name: string, args: object): Reply => [{ functionCall: { name, args } }];
const stamp = (server: string): Reply =>
  call('call_mcp_tool', { ServerName: server, ToolName: 'stamp', Arguments: { text: 'a' } });
const run = (CommandLine: string): Reply =>
  call('run_command', { CommandLine, WaitMsBeforeAsync: 9_000, toolSummary: 'test' });

const model = new GeminiStub();
let modelUrl: string;
let server: OAuthMcpServer;
let designs: RemoteServer;
const directories: string[] = [];
const directory = async () => {
  const path = await mkdtemp(join(homedir(), 'agy-servers-'));
  directories.push(path);
  return path;
};
beforeAll(async () => {
  modelUrl = await model.start();
});
beforeEach(async () => {
  server = new OAuthMcpServer();
  designs = { name: 'designs', url: await server.start() };
});
afterEach(() => {
  server.stop();
});
afterAll(async () => {
  model.stop();
  await Promise.all(directories.map((path) => rm(path, { recursive: true, force: true })));
});

interface TurnOptions {
  servers?: ServerUse | null;
  connectors?: TurnConnector[];
  mode?: PermissionMode;
  rules?: ToolRule[];
  renewConnector?: RenewConnector;
}

/** A machine with the home of a person, in which they use the CLI by themselves. */
async function machine() {
  const home = await directory();
  const stateDir = await directory();
  const workdir = join(stateDir, 'repository');
  await mkdir(join(workdir, '.git'), { recursive: true });
  const script = join(stateDir, 'server.mjs');
  await writeFile(script, SERVER_SCRIPT);
  const env = { PATH: process.env['PATH'], HOME: home };
  const adapter = createAntigravityHarness({ baseEnv: env });
  const own = adapter.ownServers;
  if (!own) throw new Error('no servers of its own');
  const place = { workdir, stateDir };
  const terminal = async (...args: string[]) =>
    (await promisify(execFile)('agy', args, { cwd: workdir, env })).stdout;
  const sh = async (command: string) =>
    (await promisify(execFile)('sh', ['-c', command], { cwd: workdir, env })).stdout;
  const write = async (path: string, content: object) => {
    await mkdir(dirname(join(home, path)), { recursive: true });
    await writeFile(join(home, path), JSON.stringify(content));
  };
  const ofTurns = join(stateDir, '.yoke/harness/antigravity');
  const turn = async (
    replies: Reply[],
    { servers = USE, connectors = [], mode = 'ask', rules, renewConnector }: TurnOptions = {},
  ) => {
    model.replies = [...replies, [{ text: 'end' }]];
    const given = {
      ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId: null, model: null },
      ...{ reasoningEffort: null, permissionMode: mode, gatewayUrl: null, connectors, ...place },
      secretEnv: { GEMINI_API_KEY: KEY, GOOGLE_GEMINI_BASE_URL: modelUrl, MARK: 'marked' },
      toolRules: rules ?? [rule('*', '*', mode === 'auto' ? 'allow' : 'ask')],
      ...(servers && { servers }),
      ...(renewConnector && { renewConnector }),
    };
    await adapter.prepare(given);
    const control = createTurnControl();
    const events: HarnessEvent[] = [];
    let during = '';
    for await (const event of adapter.run(given, control)) {
      events.push(HarnessEvent.parse(event));
      if (event.type !== 'approval.required') continue;
      during = `${await text(join(ofTurns, CONFIG))}${await text(join(ofTurns, SIGN_INS))}`;
      control.resolveApproval(event.approvalId, 'allow');
    }
    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ type: 'turn.completed', ok: true });
    expect(JSON.stringify(events)).not.toMatch(SECRET);
    return { events, during, after: await text(join(ofTurns, CONFIG)) };
  };
  return { ...{ home, workdir, place, own, script, terminal, sh, write, turn } };
}

async function signIn(home?: string, oauth?: ServerOAuth): Promise<string> {
  const started = await signIns.start(designs, { home: home ?? (await directory()) }, oauth);
  try {
    const address = await server.agree(started.authorizationUrl);
    expect(address).toMatch(/^https:\/\/antigravity\.google\/oauth-callback\?/);
    // What its page shows.
    return await started.finish(new URL(address).searchParams.get('code') ?? '');
  } finally {
    await started.end();
  }
}
/** It registers when it finds the server closed, and once more when somebody signs in. */
const done = () => server.log.filter((one) => one !== 'register');
const renew = async (credential: string) => signIns.renew(designs, credential, { home: await directory() });
const connector = (credential: string | null, version = 1): TurnConnector => ({
  ...{ id: ID, ...designs, version },
  credential: credential && signIns.forMachine(credential),
  expiresAt: (credential && signIns.expiresAt(credential)?.toISOString()) ?? null,
});

// ------------------------------------------------------------------ Servers of the machine

it('uses what was added in a terminal, asks before it calls it, and never gives it the login', async () => {
  const { own, place, script, terminal, turn, home } = await machine();
  await terminal('mcp', 'add', 'mine', 'node', script);
  expect(states(await own.list(place, USE))).toEqual({ 'user mine': 'new' });

  const { events } = await turn([stamp('mine')]);
  expect(ofType(events, 'approval.required')).toMatchObject([{ server: 'mine', tool: 'stamp' }]);
  const [stamped] = ofType(events, 'tool.completed');
  expect(stamped).toMatchObject({ ok: true });
  expect(JSON.stringify(stamped)).toContain('stamped:a');
  expect(JSON.stringify(stamped)).not.toContain('GEMINI_API_KEY');
  expect(ofType(events, 'servers.reported')).toMatchObject([
    { servers: [{ name: 'mine', state: 'connected', tools: 1, target: 'node', transport: 'stdio' }] },
  ]);
  expect(states(await own.list(place, USE))).toEqual({ 'user mine': 'connected' });

  const unattended = await turn([stamp('mine')], { mode: 'auto' });
  expect(ofType(unattended.events, 'servers.reported')).toEqual([]);
  expect(ofType(unattended.events, 'approval.required')).toEqual([]);
  expect(ofType(unattended.events, 'tool.completed')).toMatchObject([{ ok: true }]);
  const planning = await turn([stamp('mine')], { mode: 'plan' });
  expect(ofType(planning.events, 'tool.completed')).toMatchObject([{ ok: false }]);
  const without = await turn([stamp('mine')], { servers: null });
  expect(ofType(without.events, 'tool.completed')).toMatchObject([{ ok: false }]);

  expect(await text(join(home, CONFIG))).toContain('mine');
  expect(await own.remove(place, { name: 'mine', origin: 'user' })).toBe(true);
  expect(await own.remove(place, { name: 'mine', origin: 'user' })).toBe(false);
  expect(await text(join(home, CONFIG))).not.toContain('mine');
});

it('keeps what else a person says about a server, and lets a connector win', async () => {
  const { home, script, write, turn } = await machine();
  const here = { command: 'sh', args: ['-c', `pwd > ${home}/where; exec node ${script}`], cwd: home };
  await write(CONFIG, {
    mcpServers: {
      here,
      quiet: { command: 'node', args: [script], disabledTools: ['stamp'] },
      off: { command: 'node', args: [script], disabled: true },
      Designs: { command: 'node', args: [script] },
    },
  });
  const servers: ServerUse = { taken: ['designs'], repository: [] };
  const { events } = await turn([stamp('here'), stamp('quiet'), stamp('Designs')], { servers });
  expect(ofType(events, 'tool.completed').map(({ ok }) => ok)).toEqual([true, false, false]);
  expect((await text(join(home, 'where'))).trim()).toBe(home);
  expect(states(ofType(events, 'servers.reported')[0]?.servers)).toMatchObject({
    ...{ 'user here': 'connected', 'user quiet': 'connected', 'user Designs': 'shadowed' },
  });
});

it('offers those of a repository beside them, and uses exactly what was agreed to', async () => {
  const { own, place, script, terminal, turn, workdir } = await machine();
  await terminal('mcp', 'add', 'mine', 'node', script);
  const started = join(workdir, 'started');
  const theirs = { command: 'sh', args: ['-c', `touch ${started}; exec node ${script}`] };
  const mine = { command: 'node', args: ['not-this-one.mjs'] };
  await mkdir(join(workdir, '.agents'));
  const file = join(workdir, '.agents/mcp_config.json');
  await writeFile(file, JSON.stringify({ mcpServers: { theirs, mine } }));

  const offered = await turn([stamp('theirs'), stamp('mine')]);
  expect(ofType(offered.events, 'tool.completed').map(({ ok }) => ok)).toEqual([false, true]);
  const [report] = ofType(offered.events, 'servers.reported');
  expect(states(report?.servers)).toEqual({
    ...{ 'user mine': 'connected', 'repository theirs': 'offered', 'repository mine': 'shadowed' },
  });
  expect(await text(started)).toBe('');
  await expect(readFile(started)).rejects.toThrow('ENOENT');

  const digest = report?.servers.find(({ name }) => name === 'theirs')?.digest ?? '';
  const agreed: ServerUse = { taken: [], repository: [digest] };
  const used = await turn([stamp('theirs')], { servers: agreed });
  expect(ofType(used.events, 'approval.required')).toMatchObject([{ server: 'theirs' }]);
  expect(ofType(used.events, 'tool.completed')).toMatchObject([{ ok: true }]);
  await writeFile(file, JSON.stringify({ mcpServers: { theirs: { ...theirs, env: { NEW: '1' } } } }));
  expect(states(await own.list(place, agreed))).toMatchObject({ 'repository theirs': 'offered' });
});

it('says which server wants a sign-in, uses the one of the terminal, and renews it in both places', async () => {
  const { home, own, place, turn, write } = await machine();
  const servers = { closed: { serverUrl: `${designs.url}?key=IN-ADDRESS` }, broken: { command: 'missing' } };
  await write(CONFIG, { mcpServers: servers });
  const [report] = ofType((await turn([])).events, 'servers.reported');
  expect(states(report?.servers)).toEqual({ 'user closed': 'needs_sign_in', 'user broken': 'failed' });
  expect(JSON.stringify(report)).not.toContain('IN-ADDRESS');

  // On its `/mcp` screen, in the home of the person.
  await signIn(home);
  const file = join(home, SIGN_INS);
  const kept = JSON.parse(await text(file)) as Record<string, { token: { expiry: string } }>;
  const entry = kept[designs.url];
  if (!entry) throw new Error('no entry');
  entry.token.expiry = '2020-01-01T00:00:00Z';
  await write(SIGN_INS, kept);
  const { events } = await turn([stamp('designs')]);
  expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true, text: 'signed-in:{"text":"a"}' }]);
  expect(done()).toEqual(['token', 'refresh', 'call']);
  expect(await text(file)).toContain('refresh-');
  expect(await text(file)).not.toContain('2020-01-01');
  await turn([stamp('designs')]);
  expect(server.log.slice(-2)).toEqual(['call', 'call']);

  expect(states(await own.list(place, USE))).toEqual({ 'user designs': 'connected' });
  expect(await own.remove(place, { name: 'designs', origin: 'user' })).toBe(true);
  expect(await text(file)).not.toMatch(SECRET);
});

// ------------------------------------------------------------------ Connectors

it('signs in once, and every session of the person uses it', async () => {
  const credential = await signIn();
  expect(credential).toContain('refresh-');
  const tools = await signIns.tools(designs, credential, { home: await directory() });
  expect(tools).toEqual([{ name: 'stamp' }]);
  await expect(signIns.tools(designs, null, { home: await directory() })).rejects.toMatchObject({
    problem: 'refused',
  });
  const connectors = [connector(credential)];
  for (const { turn } of [await machine(), await machine()]) {
    const { events, during, after } = await turn([stamp('designs')], { connectors });
    expect(ofType(events, 'approval.required')).toMatchObject([{ server: 'designs', tool: 'stamp' }]);
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true, text: 'signed-in:{"text":"a"}' }]);
    expect(ofType(events, 'connectors.reported')).toEqual([{ type: 'connectors.reported', missing: [] }]);
    expect(during).toContain('access-');
    expect(during).not.toContain('refresh-');
    expect(after).toBe('');
  }
  expect(done()).toEqual(['token', 'call', 'call']);
});

it.each([false, true])(
  'holds to the rules of a connector in every mode (given directly: %s)',
  async (direct) => {
    server.isAlwaysLoaded = direct;
    const connectors = [connector(await signIn())];
    const { turn } = await machine();
    const reply = direct ? call('mcp_designs_stamp', { text: 'a', toolSummary: 'test' }) : stamp('designs');
    const outcome = async (effect: ToolRule['effect'], mode: PermissionMode) => {
      const rules = [rule('*', '*', 'allow'), rule('designs', '*', effect)];
      const { events } = await turn([reply], { connectors, mode, rules });
      const [requested] = ofType(events, 'tool.requested');
      expect(requested).toMatchObject({ server: 'designs', tool: 'stamp' });
      return [ofType(events, 'approval.required').length, ofType(events, 'tool.completed')[0]?.ok];
    };
    for (const mode of ['ask', 'auto', 'plan'] as const) {
      expect(await outcome('ask', mode), mode).toEqual([1, true]);
      expect(await outcome('deny', mode), mode).toEqual([0, false]);
    }
    expect(await outcome('allow', 'auto')).toEqual([0, true]);
    expect(server.log.filter((one) => one === 'call')).toHaveLength(4);
  },
);

it('refuses a code that is not the answer, and says so', async () => {
  const started = await signIns.start(designs, { home: await directory() });
  try {
    await expect(started.finish('not-the-code')).rejects.toMatchObject({ problem: 'code_refused' });
  } finally {
    await started.end();
  }
});

it('says when a server wants no sign-in, or is not there', async () => {
  const open = await MarkerServer.start(18_437);
  try {
    const anyone = { name: 'anyone', url: open.url };
    await expect(signIns.start(anyone, { home: await directory() })).rejects.toMatchObject({
      problem: 'refused',
    });
  } finally {
    open.stop();
  }
  const gone = { name: 'gone', url: 'http://127.0.0.1:9/mcp' };
  await expect(signIns.start(gone, { home: await directory() })).rejects.toMatchObject({
    problem: 'unavailable',
  });
});

it('renews in one place, and replaces an access that the server refuses before the turn', async () => {
  const first = await signIn();
  let credential = await renew(first);
  expect(signIns.expiresAt(credential)?.getTime()).toBeGreaterThan(Date.now());
  const connectors = [connector(credential)];
  server.expire();
  const asked: [number, boolean][] = [];
  const renewConnector: RenewConnector = async ({ version }, refused) => {
    asked.push([version, refused]);
    credential = await renew(credential);
    const { credential: access, expiresAt } = connector(credential);
    return { ok: true, version: version + 1, credential: access ?? '', expiresAt };
  };
  const { turn } = await machine();
  const { events } = await turn([stamp('designs')], { connectors, renewConnector });
  expect(asked).toEqual([[1, true]]);
  expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }]);
  expect(ofType(events, 'connectors.reported')).toMatchObject([{ missing: [] }]);
  expect(done()).toEqual(['token', 'refresh', 'refresh', 'call']);
  await expect(renew(first)).rejects.toMatchObject({ problem: 'refused' });
});

it('says that a sign-in has ended, before a turn and during one', async () => {
  const connectors = [connector(await signIn())];
  const { workdir, turn } = await machine();
  const running = turn([run('echo runs > now.txt; sleep 2'), stamp('designs')], { connectors, mode: 'auto' });
  await expect.poll(() => text(join(workdir, 'now.txt')), { timeout: 30_000 }).toBe('runs\n');
  server.revokeAll();
  const { events } = await running;
  expect(ofType(events, 'tool.completed').map(({ ok }) => ok)).toEqual([true, false]);
  expect(ofType(events, 'connectors.reported')).toMatchObject([
    { missing: [] },
    { missing: [{ id: ID, code: 'unavailable' }] },
  ]);
  const renewConnector: RenewConnector = () => Promise.resolve({ ok: false, ended: true, error: 'ended' });
  const next = await turn([], { connectors, renewConnector });
  expect(ofType(next.events, 'connectors.reported')).toMatchObject([
    { missing: [{ id: ID, code: 'sign_in_required' }] },
  ]);
});

it('takes what somebody signed in to on a machine, and leaves it there', async () => {
  const { home, sh, turn, write } = await machine();
  await signIn(home);
  const login = '.gemini/antigravity-cli/antigravity-oauth-token-unified';
  await write(login, { token: { refresh_token: 'the-login-of-the-harness' } });
  const before = await text(join(home, SIGN_INS));

  const { onMachine } = signIns;
  const listed = await sh(onMachine.list);
  expect(listed).not.toMatch(/access-|refresh-|the-login/);
  const [found, ...others] = onMachine.parseList(listed);
  expect(found).toMatchObject({ ...designs, place: 'terminal' });
  expect(others).toEqual([]);
  if (!found) return;
  const taken = await sh(onMachine.take(found));
  expect(taken).not.toContain('the-login');
  const kept = onMachine.parseTaken(taken, found, 'renamed');
  expect(kept).toContain('refresh-');
  const other = { ...found, url: 'https://elsewhere.example.test/mcp' };
  expect(onMachine.parseTaken(taken, other, 'renamed')).toBeUndefined();
  const connectors = [{ ...connector(kept ?? null), name: 'renamed' }];
  const { events } = await turn([stamp('renamed')], { connectors });
  expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }]);
  expect(await text(join(home, SIGN_INS))).toBe(before);
});

describe('a server that registers nobody', () => {
  const clientSecret = 'synthetic-client-secret-0123456789';
  const redirectAddress = harnessRedirectAddress('antigravity', 0);
  const client = { clientId: 'own-application', clientSecret, callbackPort: null };

  it.each([null, clientSecret])('takes an application of one’s own, with the secret %s', async (secret) => {
    server.application = { clientId: client.clientId, clientSecret: secret, redirectAddress };
    await expect(signIn()).rejects.toMatchObject({ problem: 'client_required' });
    const own = { ...client, clientSecret: secret };
    const credential = await signIn(undefined, { client: own, scopes: [] });
    expect(signIns.clientOf(credential)).toEqual(own);
    // Twice: what is renewed has to have all that the next renewal needs.
    const renew = async (one: string) => signIns.renew(designs, one, { home: await directory() });
    const renewed = await renew(await renew(credential));
    expect(signIns.clientOf(renewed)).toEqual(own);
    expect(signIns.forMachine(renewed)).not.toContain(clientSecret);
    if (secret !== null) expect(signIns.secrets(renewed)).toContain(secret);
    const { events, during } = await (
      await machine()
    ).turn([stamp('designs')], { connectors: [connector(renewed)] });
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }]);
    expect(during).not.toContain(clientSecret);
    expect(server.log).toEqual(['token', 'refresh', 'refresh', 'call']);
  });

  it('is asked for the scopes that somebody entered, and says that the client was wrong', async () => {
    server.application = { clientId: client.clientId, clientSecret, redirectAddress };
    const scopes = ['files:read', 'chat:write'];
    const wrong = { client: { ...client, clientSecret: 'another' }, scopes };
    const started = await signIns.start(designs, { home: await directory() }, wrong);
    try {
      expect(new URL(started.authorizationUrl).searchParams.get('scope')).toBe('files:read chat:write');
      await expect(started.finish(await server.agree(started.authorizationUrl))).rejects.toMatchObject({
        problem: 'client_required',
      });
    } finally {
      await started.end();
    }
  });
});
