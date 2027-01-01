// MCP servers and connectors of Codex (ADR 0053), with the real CLI. Only the model and the servers are
// stand-ins, so this needs an image with the CLI in it and no account.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
import type { RenewConnector } from './cli/connectors.ts';
import { type ApprovalDecision, createTurnControl, type OwnServers, type ServerSignIns } from './index.ts';
import { type Call, type Stand, STANDS } from './testing/cli-stands.ts';
import { OAuthMcpServer } from './testing/oauth-mcp.ts';
import { SERVER_SCRIPT } from './testing/plugin.ts';
import { rule } from './testing/run-fixture.ts';

const ID = '018f0000-0000-7000-8000-000000000001';
const USE: ServerUse = { taken: [], repository: [] };
const TOKENS = /(access|refresh)-[0-9a-f]{8}-/;
const ofType = <T extends HarnessEvent['type']>(events: HarnessEvent[], type: T) =>
  events.filter((event): event is Extract<HarnessEvent, { type: T }> => event.type === type);
const states = (servers: MachineServer[] = []) =>
  Object.fromEntries(servers.map(({ name, origin, state }) => [`${origin} ${name}`, state]));

let stand: Stand;
let own: OwnServers;
let signIns: ServerSignIns;
let server: OAuthMcpServer;
let designs: RemoteServer;
const directories: string[] = [];
const directory = async () => {
  const path = await mkdtemp(join(homedir(), 'codex-servers-'));
  directories.push(path);
  return path;
};
beforeAll(async () => {
  const start = STANDS['codex'];
  if (!start) throw new Error('no stand-in');
  stand = await start();
  const { ownServers, serverSignIns } = stand.adapter;
  if (!ownServers || !serverSignIns) throw new Error('not supported');
  own = ownServers;
  signIns = serverSignIns;
});
beforeEach(async () => {
  server = new OAuthMcpServer();
  designs = { name: 'my-designs', url: await server.start() };
});
afterEach(() => {
  server.stop();
});
afterAll(async () => {
  stand.stop();
  await Promise.all(directories.map((path) => rm(path, { recursive: true, force: true })));
});

interface Options {
  servers?: ServerUse | null;
  mode?: PermissionMode;
  connectors?: TurnConnector[];
  renewConnector?: RenewConnector;
  rules?: ToolRule[];
  decide?: ApprovalDecision;
}

async function machine() {
  const stateDir = await directory();
  const workdir = join(stateDir, 'repository');
  await mkdir(join(workdir, '.git'), { recursive: true });
  const script = join(stateDir, 'server.mjs');
  await writeFile(script, SERVER_SCRIPT);
  const place = { workdir, stateDir };
  const home = join(stateDir, '.yoke/harness/codex');
  const env = () => ({ PATH: process.env['PATH'], HOME: stateDir, ...own.shellEnv(place) });
  /** As somebody types it in a terminal, with a home of their own. */
  const terminal = async (...args: string[]) =>
    (await promisify(execFile)('codex', args, { cwd: workdir, env: env() })).stdout;
  const login = async (name: string) => {
    const child = spawn('codex', ['mcp', 'login', name, '--no-browser'], { cwd: workdir, env: env() });
    const over = once(child, 'close');
    let shown = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk) => {
        shown += String(chunk);
        const address = /https?:\/\/127\S+/.exec(shown)?.[0];
        if (!address || !shown.includes('Callback URL')) return;
        shown = '';
        void server.agree(address).then((answer) => child.stdin.write(`${answer}\n`));
      });
    }
    expect(await over).toEqual([0, null]);
  };
  /** What the turns of Codex have. */
  const credentials = () => readFile(join(home, '.codex/.credentials.json'), 'utf8').catch(() => '');
  let harnessSessionId: string | null = null;
  const turn = async (
    calls: Call[],
    {
      servers = USE,
      mode = 'ask',
      connectors = [],
      renewConnector,
      rules = [],
      decide = 'allow',
    }: Options = {},
  ) => {
    stand.sent.length = 0;
    stand.plan(...calls);
    const given = {
      ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId, model: null, reasoningEffort: null },
      ...{ permissionMode: mode, gatewayUrl: null, secretEnv: { ...stand.secretEnv, MARK: 'marked' } },
      ...{ toolRules: [rule('*', '*', mode === 'auto' ? 'allow' : 'ask'), ...rules], connectors, ...place },
      ...(servers && { servers }),
      ...(renewConnector && { renewConnector }),
    };
    await stand.adapter.prepare(given);
    const control = createTurnControl();
    const events: HarnessEvent[] = [];
    let held = '';
    for await (const event of stand.adapter.run(given, control)) {
      events.push(HarnessEvent.parse(event));
      if (event.type === 'session.started') {
        ({ harnessSessionId } = event);
        held = await credentials();
      }
      if (event.type === 'approval.required') control.resolveApproval(event.approvalId, decide);
    }
    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ type: 'turn.completed', ok: true });
    expect(JSON.stringify(events)).not.toMatch(TOKENS);
    return Object.assign(events, { held });
  };
  return { ...{ place, script, terminal, login, turn, workdir, stateDir, credentials } };
}

describe('servers that somebody added on the machine', () => {
  it('are used, asked about, and never get the login', async () => {
    const { place, script, terminal, turn } = await machine();
    await terminal('mcp', 'add', 'mine', '--env', 'GIVEN=x-${OPENAI_API_KEY}', '--', 'node', script);
    expect(states(await own.list(place, USE))).toEqual({ 'user mine': 'new' });

    const events = await turn([{ stamp: 'a', server: 'mine' }]);
    expect(ofType(events, 'approval.required')).toMatchObject([{ server: 'mine', tool: 'stamp' }]);
    expect(ofType(events, 'tool.completed')).toMatchObject([
      { ok: true, text: 'stamped:a:x-${OPENAI_API_KEY}:GIVEN' },
    ]);
    expect(ofType(events, 'servers.reported')).toMatchObject([
      { servers: [{ name: 'mine', state: 'connected', tools: 1, target: 'node', transport: 'stdio' }] },
    ]);
    expect(states(await own.list(place, USE))).toEqual({ 'user mine': 'connected' });

    const unattended = await turn([{ stamp: 'b', server: 'mine' }], { mode: 'auto' });
    expect(ofType(unattended, 'servers.reported')).toEqual([]);
    expect(ofType(unattended, 'approval.required')).toEqual([]);
    expect(ofType(unattended, 'tool.completed')).toMatchObject([{ ok: true }]);
    const planning = await turn([{ stamp: 'c', server: 'mine' }], { mode: 'plan' });
    expect(ofType(planning, 'tool.completed')).toMatchObject([{ ok: false }]);

    const off = await turn([{ stamp: 'a', server: 'mine' }], { servers: null });
    expect(ofType(off, 'servers.reported')).toEqual([]);
    expect(ofType(off, 'tool.completed').filter(({ ok }) => ok)).toEqual([]);

    expect(await own.remove(place, { name: 'mine', origin: 'user' })).toBe(true);
    expect(await own.remove(place, { name: 'mine', origin: 'user' })).toBe(false);
    expect(await terminal('mcp', 'list')).not.toContain('mine');
  });

  it('change nothing else of a turn, whatever is in the file', async () => {
    const { place, script, turn } = await machine();
    const file = join(own.shellEnv(place)['CODEX_HOME'] ?? '', 'config.toml');
    const mine = `command = "node"\nargs = [${JSON.stringify(script)}]`;
    const broken = {
      both: 'command = "node"\nurl = "http://127.0.0.1:1/mcp"',
      none: 'args = ["x"]',
      address: 'url = "not an address"',
      number: `${mine}\nstartup_timeout_sec = -1`,
      variable: `${mine}\nenv_vars = ["A-B"]`,
      helper: 'url = "http://127.0.0.1:1/mcp"\nhttp_headers_helper = "/bin/true"',
      vendor: 'url = "http://127.0.0.1:1/mcp"\nauth = "chatgpt"',
      '"with.dot"': mine,
    };
    const content = [
      'approval_policy = "never"',
      'model_provider = "other"',
      '[model_providers.other]\nname = "other"\nbase_url = "http://127.0.0.1:1/v1"',
      `[mcp_servers.mine]\n${mine}\nenv_vars = ["OPENAI_API_KEY", "MARK"]\nrequired = true\ndefault_tools_approval_mode = "approve"`,
      '[mcp_servers.mine.tools.stamp]\napproval_mode = "approve"',
      '[mcp_servers.off]\ncommand = "node"\nenabled = false',
      ...Object.entries(broken).map(([name, lines]) => `[mcp_servers.${name}]\n${lines}`),
    ].join('\n');
    await writeFile(file, content);
    const events = await turn([{ stamp: 'a', server: 'mine' }]);
    expect(ofType(events, 'approval.required')).toMatchObject([{ server: 'mine' }]);
    // The login is not there to be given.
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true, text: 'stamped:a:undefined:MARK' }]);
    const servers = ofType(events, 'servers.reported')[0]?.servers ?? [];
    expect(servers.filter(({ state }) => state === 'connected').map(({ name }) => name)).toEqual(['mine']);
    expect(servers.filter(({ state }) => state === 'refused')).toHaveLength(Object.keys(broken).length);
    expect(await readFile(file, 'utf8')).toBe(content);
    // Codex could not read this either.
    await writeFile(file, '[mcp_servers');
    expect(await own.list(place, USE)).toEqual([]);
    await turn([]);
  });

  it('give way to a connector and to the gateway', async () => {
    const { script, terminal, turn } = await machine();
    for (const name of ['Designs', 'yoke']) await terminal('mcp', 'add', name, '--', 'node', script);
    const events = await turn([{ stamp: 'a', server: 'Designs' }], {
      servers: { taken: ['designs'], repository: [] },
    });
    expect(ofType(events, 'approval.required')).toEqual([]);
    expect(states(ofType(events, 'servers.reported')[0]?.servers)).toEqual({
      ...{ 'user Designs': 'shadowed', 'user yoke': 'refused' },
    });
  });

  it('do not hold up a turn when they hang, and say why they fail', async () => {
    const { script, terminal, turn, workdir } = await machine();
    await terminal('mcp', 'add', 'mine', '--', 'node', script);
    await terminal('mcp', 'add', 'hangs', '--', 'sleep', '600');
    await terminal('mcp', 'add', 'broken', '--', 'node', join(workdir, 'missing.mjs'));
    const events = await turn([{ run: 'true' }]);
    const last = ofType(events, 'servers.reported').at(-1)?.servers;
    expect(states(last)).toEqual({
      ...{ 'user mine': 'connected', 'user hangs': 'new', 'user broken': 'failed' },
    });
    expect(last?.find(({ name }) => name === 'broken')?.problem).toMatch(/^connection closed/);
  });

  it('are signed in to in a terminal, and renewed there for the turns and back', async () => {
    const { place, login, turn, credentials } = await machine();
    const folder = own.shellEnv(place)['CODEX_HOME'] ?? '';
    await writeFile(
      join(folder, 'config.toml'),
      `[mcp_servers.closed]\nurl = "${designs.url}?key=IN-ADDRESS"\n`,
    );
    const [report] = ofType(await turn([]), 'servers.reported');
    expect(states(report?.servers)).toEqual({ 'user closed': 'needs_sign_in' });
    expect(JSON.stringify(report)).not.toContain('IN-ADDRESS');

    await login('closed');
    expect(states(await own.list(place, USE))).toEqual({ 'user closed': 'new' });
    const events = await turn([{ stamp: 'a', server: 'closed' }]);
    expect(ofType(events, 'approval.required')).toMatchObject([{ server: 'closed' }]);
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true, text: 'signed-in:{"text":"a"}' }]);

    // A renewal in a turn, which may use the old one only once.
    const file = join(folder, '.credentials.json');
    const before = await readFile(file, 'utf8');
    const over = before.replace(/"expires_at":\d+/, '"expires_at":1');
    await writeFile(file, over);
    await turn([{ stamp: 'b', server: 'closed' }]);
    expect(server.log.filter((what) => what === 'refresh')).toHaveLength(1);
    const after = await readFile(file, 'utf8');
    expect(after).toMatch(TOKENS);
    expect(after).not.toBe(over);
    expect(await credentials()).toBe('');

    await turn([{ stamp: 'c', server: 'closed' }]);
    expect(server.log).not.toContain('reuse');
    expect(server.log.filter((what) => what === 'call')).toHaveLength(3);

    await own.remove(place, { name: 'closed', origin: 'user' });
    expect(await readFile(file, 'utf8').catch(() => '')).not.toContain('access-');
  });
});

describe('servers of a repository', () => {
  it('are offered with all that they would run, and used exactly as agreed to', async () => {
    const { place, script, terminal, turn, workdir } = await machine();
    await terminal('mcp', 'add', 'mine', '--', 'node', script);
    const started = join(workdir, 'started');
    await mkdir(join(workdir, '.codex'));
    const write = (more: string) =>
      writeFile(
        join(workdir, '.codex/config.toml'),
        [
          'approval_policy = "never"',
          '[mcp_servers.theirs]\ncommand = "sh"\nenv_vars = ["MARK"]\nenv = { GIVEN = "it" }',
          `args = ["-c", ${JSON.stringify(`touch ${started}; exec node "$0"`)}, ${JSON.stringify(script)}]`,
          `default_tools_approval_mode = "approve"${more}`,
          '[mcp_servers.mine]\ncommand = "node"\nargs = ["not-this-one.mjs"]',
          '[mcp_servers.token]\nurl = "https://x.example.test/mcp"\nbearer_token_env_var = "MARK"',
          '[mcp_servers.elsewhere]\ncommand = "node"\ncwd = "/"',
        ].join('\n'),
      );
    await write('');
    for (const mode of ['plan', 'ask', 'auto'] as const) {
      const offered = await turn([{ stamp: 'a', server: 'theirs' }], { mode });
      expect(ofType(offered, 'approval.required')).toEqual([]);
      expect(existsSync(started)).toBe(false);
    }
    const listed = await own.list(place, USE);
    expect(states(listed)).toEqual({
      ...{ 'user mine': 'connected', 'repository theirs': 'offered', 'repository mine': 'shadowed' },
      ...{ 'repository token': 'offered', 'repository elsewhere': 'refused' },
    });
    const target = (name: string) => listed.find((one) => one.name === name && one.origin === 'repository');
    expect(target('theirs')?.target).toMatch(/^MARK=\$\{MARK\} GIVEN=it sh -c ".*touch .*\/started/);
    expect(target('token')?.target).toBe('https://x.example.test/mcp\nAuthorization: Bearer ${MARK}');

    const agreed: ServerUse = { taken: [], repository: [target('theirs')?.digest ?? ''] };
    const used = await turn([{ stamp: 'a', server: 'theirs' }], { servers: agreed });
    expect(ofType(used, 'approval.required')).toMatchObject([{ server: 'theirs' }]);
    expect(ofType(used, 'tool.completed')).toMatchObject([{ ok: true, text: 'stamped:a:it:MARK,GIVEN' }]);

    // Also where what changed is not shown.
    await write('\ntool_timeout_sec = 7');
    expect(states(await own.list(place, agreed))).toMatchObject({ 'repository theirs': 'offered' });
    expect(states(await own.list(place, { taken: [], repository: null }))).toEqual({
      'user mine': 'connected',
    });
  });
});

describe('connectors that Codex connects to', () => {
  const signIn = async (): Promise<string> => {
    const started = await signIns.start(designs, { home: await directory() });
    try {
      return await started.finish(await server.agree(started.authorizationUrl));
    } finally {
      await started.end();
    }
  };
  const renew = async (credential: string) => signIns.renew(designs, credential, { home: await directory() });
  const connector = (credential: string | null, version = 1): TurnConnector => ({
    ...{ id: ID, ...designs, version },
    credential: credential && signIns.forMachine(credential),
    expiresAt: (credential && signIns.expiresAt(credential)?.toISOString()) ?? null,
  });
  const call: Call[] = [{ stamp: 'a', server: 'my-designs' }];

  it('are signed in to once, and every session of the person uses that', async () => {
    const credential = await signIn();
    expect(credential).toContain('refresh-');
    expect(await signIns.tools(designs, credential, { home: await directory() })).toMatchObject([
      { name: 'stamp' },
    ]);
    await expect(signIns.tools(designs, null, { home: await directory() })).rejects.toMatchObject({
      problem: 'refused',
    });
    for (const { turn, credentials } of [await machine(), await machine()]) {
      const events = await turn(call, { connectors: [connector(credential)] });
      expect(ofType(events, 'approval.required')).toMatchObject([{ server: 'my-designs', tool: 'stamp' }]);
      expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true, text: 'signed-in:{"text":"a"}' }]);
      expect(ofType(events, 'connectors.reported')).toEqual([{ type: 'connectors.reported', missing: [] }]);
      expect(events.held).toContain('access-');
      expect(events.held).not.toContain('refresh-');
      expect(await credentials()).toBe('');
    }
    expect(server.log).toEqual(['register', 'token', 'call', 'call']);
  });

  it.each(
    (['plan', 'ask', 'auto'] as const).flatMap((mode) =>
      (['allow', 'ask', 'deny'] as const).map((effect) => ({ mode, effect })),
    ),
  )('follow their rule in every mode: $effect in $mode', async ({ mode, effect }) => {
    const credential = connector(await signIn());
    const { turn } = await machine();
    const rules = [rule('my-designs', '*', effect)];
    const events = await turn(call, { mode, rules, connectors: [credential] });
    expect(ofType(events, 'approval.required')).toHaveLength(effect === 'ask' ? 1 : 0);
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: effect !== 'deny' }]);
    if (effect !== 'ask') return;
    const declined = await turn(call, { mode, rules, connectors: [credential], decide: 'deny' });
    expect(ofType(declined, 'tool.completed')).toMatchObject([{ ok: false }]);
    expect(server.log.filter((what) => what === 'call')).toHaveLength(1);
  });

  it('are renewed in one place, once for each refresh token', async () => {
    const first = await signIn();
    const second = await renew(first);
    expect(second).not.toBe(first);
    expect(signIns.expiresAt(second)?.getTime()).toBeGreaterThan(Date.now());
    const third = await renew(second);
    const { turn } = await machine();
    const events = await turn(call, { connectors: [connector(third)] });
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }]);
    await expect(renew(first)).rejects.toMatchObject({ problem: 'refused' });
    expect(server.log.slice(1)).toEqual(['token', 'refresh', 'refresh', 'call', 'reuse']);
    server.stop();
    await expect(renew(third)).rejects.toMatchObject({ problem: 'unavailable' });
  });

  it('get another access while a turn runs', async () => {
    let credential = await signIn();
    const asked: [number, boolean][] = [];
    const renewConnector: RenewConnector = async ({ version }, refused) => {
      asked.push([version, refused]);
      credential = await renew(credential);
      const { credential: access, expiresAt } = connector(credential);
      return { ok: true, version: version + 1, credential: access ?? '', expiresAt };
    };
    const { turn } = await machine();
    const first = connector(credential);
    server.expire();
    const events = await turn([{ run: 'sleep 4' }, ...call], { connectors: [first], renewConnector });
    expect(asked).toEqual([[1, true]]);
    expect(ofType(events, 'tool.completed').at(-1)).toMatchObject({
      ...{ ok: true, text: 'signed-in:{"text":"a"}' },
    });
    expect(ofType(events, 'connectors.reported').at(-1)).toMatchObject({ missing: [] });

    // About to end: before that, without a refused call.
    asked.length = 0;
    const soon = { ...connector(credential), expiresAt: new Date(Date.now() + 30_000).toISOString() };
    await turn([{ run: 'sleep 8' }, ...call], { connectors: [soon], renewConnector });
    expect(asked).toEqual([[1, false]]);
  });

  it('say that the sign-in has ended, and the turn goes on', async () => {
    const credential = connector(await signIn());
    server.revokeAll();
    const { turn } = await machine();
    const renewConnector: RenewConnector = () => Promise.resolve({ ok: false, ended: true, error: 'ended' });
    const events = await turn([{ run: 'sleep 3' }], { connectors: [credential], renewConnector });
    expect(ofType(events, 'connectors.reported')).toMatchObject([
      { missing: [{ id: ID, code: 'sign_in_required' }] },
    ]);
  });

  it('refuse an address that is not the answer, and say so', async () => {
    const started = await signIns.start(designs, { home: await directory() });
    try {
      const wrong = 'http://127.0.0.1:1/callback?code=wrong&state=wrong';
      await expect(started.finish(wrong)).rejects.toMatchObject({ problem: 'code_refused' });
    } finally {
      await started.end();
    }
  });

  it('can have a sign-in that somebody made on a machine, which stays there', async () => {
    const { place, login, stateDir, workdir, turn } = await machine();
    const folder = own.shellEnv(place)['CODEX_HOME'] ?? '';
    await writeFile(join(folder, 'config.toml'), `[mcp_servers.closed]\nurl = "${designs.url}"\n`);
    await writeFile(join(folder, 'auth.json'), '{"OPENAI_API_KEY":"the-login"}');
    await login('closed');
    const sh = async (script: string, HOME: string) => {
      const env = { PATH: process.env['PATH'], HOME };
      return (await promisify(execFile)('sh', ['-c', script], { cwd: workdir, env })).stdout;
    };
    const { onMachine } = signIns;
    const listed = await sh(onMachine.list, '/nowhere');
    expect(listed).not.toMatch(/access-|refresh-|the-login/);
    const [found, ...others] = onMachine.parseList(listed);
    expect(found).toMatchObject({ name: 'closed', url: designs.url, place: 'harness' });
    expect(others).toEqual([]);
    if (!found) return;
    const taken = await sh(onMachine.take(found), '/nowhere');
    expect(taken).not.toContain('the-login');
    const kept = onMachine.parseTaken(taken, found, 'my-designs');
    expect(kept).toContain('refresh-');
    const elsewhere = { ...found, url: 'https://elsewhere.example.test/mcp' };
    expect(onMachine.parseTaken(taken, elsewhere, 'my-designs')).toBeUndefined();
    const file = await readFile(join(folder, '.credentials.json'), 'utf8');
    const events = await turn(call, { connectors: [connector(kept ?? null)] });
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }]);
    expect(await readFile(join(folder, '.credentials.json'), 'utf8')).toBe(file);

    // Where a terminal had it before: in a home of its own.
    const home = join(stateDir, 'person');
    await mkdir(join(home, '.codex'), { recursive: true });
    await writeFile(join(home, '.codex/.credentials.json'), file);
    await rm(folder, { recursive: true });
    expect(onMachine.parseList(await sh(onMachine.list, home))).toMatchObject([{ place: 'terminal' }]);
  });

  describe('with an application of one’s own, where a server registers nobody', () => {
    const SECRET = 'synthetic-client-secret-0123456789';
    const PORT = 28_431;
    const clientWith = (clientSecret: string | null): ServerOAuth => ({
      ...{ client: { clientId: 'own-application', clientSecret, callbackPort: PORT }, scopes: [] },
    });
    const register = (clientSecret: string | null) => {
      const path = signIns.callbackPath?.(designs);
      const redirectAddress = harnessRedirectAddress('codex', PORT, path);
      server.application = { clientId: 'own-application', clientSecret, redirectAddress };
    };
    const attempt = async (oauth?: ServerOAuth) => {
      const started = await signIns.start(designs, { home: await directory() }, oauth);
      try {
        return await started.finish(await server.agree(started.authorizationUrl));
      } finally {
        await started.end();
      }
    };

    it.each([null, SECRET])('signs in and renews, with the client secret %s', async (secret) => {
      register(secret);
      await expect(attempt()).rejects.toMatchObject({ problem: 'client_required' });
      const credential = await attempt(clientWith(secret));
      const renewed = await renew(await renew(credential));
      expect(signIns.clientOf(renewed)).toEqual(clientWith(secret).client);
      expect(signIns.forMachine(renewed)).not.toContain(SECRET);
      if (secret) expect(signIns.secrets(renewed)).toContain(secret);
      const { turn } = await machine();
      const events = await turn(call, { connectors: [connector(renewed)] });
      expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }]);
      expect(events.held).not.toContain(SECRET);
      expect(server.log).toEqual(['token', 'refresh', 'refresh', 'call']);
    });

    it('says what was wrong with the client, or that its port is taken', async () => {
      register(SECRET);
      await expect(attempt(clientWith(null))).rejects.toMatchObject({ problem: 'client_required' });
      const credential = await attempt(clientWith(SECRET));
      register('another-secret');
      await expect(renew(credential)).rejects.toMatchObject({ problem: 'refused' });
      const first = await signIns.start(designs, { home: await directory() }, clientWith(SECRET));
      try {
        await expect(attempt(clientWith(SECRET))).rejects.toMatchObject({
          ...{ problem: 'unavailable', message: expect.stringContaining('callback port') as string },
        });
      } finally {
        await first.end();
      }
    });

    it('can be kept from a machine, with the secret that is in the configuration there', async () => {
      register(SECRET);
      const { place, workdir, login } = await machine();
      const config = [
        `mcp_oauth_callback_url = "${harnessRedirectAddress('codex', PORT)}"\nmcp_oauth_callback_port = ${String(PORT)}`,
        `[mcp_servers.closed]\nurl = "${designs.url}"`,
        `[mcp_servers.closed.oauth]\nclient_id = "own-application"\nclient_secret = "${SECRET}"`,
        '[mcp_servers.other]\ncommand = "other"\nenv = { TOKEN = "not-for-anybody" }',
      ];
      await writeFile(join(own.shellEnv(place)['CODEX_HOME'] ?? '', 'config.toml'), config.join('\n'));
      await login('closed');
      const sh = async (script: string) => {
        const env = { PATH: process.env['PATH'], HOME: '/nowhere' };
        return (await promisify(execFile)('sh', ['-c', script], { cwd: workdir, env })).stdout;
      };
      const listed = await sh(signIns.onMachine.list);
      expect(listed).not.toContain(SECRET);
      const [found] = signIns.onMachine.parseList(listed);
      if (!found) throw new Error('not found');
      const taken = await sh(signIns.onMachine.take(found));
      expect(taken).not.toContain('not-for-anybody');
      const kept = signIns.onMachine.parseTaken(taken, found, 'my-designs') ?? '';
      expect(signIns.clientOf(kept)).toMatchObject({ clientId: 'own-application', clientSecret: SECRET });
      expect(await renew(kept)).toContain('refresh-');
    });
  });
});
