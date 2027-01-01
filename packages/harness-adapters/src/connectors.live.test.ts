// Connectors that a harness connects to itself (ADR 0053), with the real CLI and a server whose refresh
// tokens work once. Only the model is a stand-in, so this needs an image with the CLI in it and no account.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  HarnessEvent,
  type PermissionMode,
  type RemoteServer,
  type ServerOAuth,
  type TurnConnector,
} from '@yoke/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RenewConnector } from './cli/connectors.ts';
import { createTurnControl, type ServerSignIns } from './index.ts';
import { type Call, type Stand, STANDS } from './testing/cli-stands.ts';
import { OAuthMcpServer } from './testing/oauth-mcp.ts';
import { rule } from './testing/run-fixture.ts';

const KIND = 'claude-code';
const ID = '018f0000-0000-7000-8000-000000000001';
const ofType = <T extends HarnessEvent['type']>(events: HarnessEvent[], type: T) =>
  events.filter((event): event is Extract<HarnessEvent, { type: T }> => event.type === type);

let stand: Stand;
let signIns: ServerSignIns;
let server: OAuthMcpServer;
let designs: RemoteServer;
const directories: string[] = [];
const directory = async () => {
  const path = await mkdtemp(join(homedir(), 'connectors-'));
  directories.push(path);
  return path;
};
beforeAll(async () => {
  const start = STANDS[KIND];
  if (!start) throw new Error(KIND);
  stand = await start();
  const { serverSignIns } = stand.adapter;
  if (!serverSignIns) throw new Error('no sign-ins');
  signIns = serverSignIns;
});
afterEach(() => {
  server.stop();
});
beforeEach(async () => {
  server = new OAuthMcpServer();
  designs = { name: 'designs', url: await server.start() };
});
afterAll(async () => {
  stand.stop();
  await Promise.all(directories.map((path) => rm(path, { recursive: true, force: true })));
});

async function signIn(): Promise<string> {
  const started = await signIns.start(designs, { home: await directory() });
  try {
    return await started.finish(await server.agree(started.authorizationUrl));
  } finally {
    await started.end();
  }
}
const renew = async (credential: string) => signIns.renew(designs, credential, { home: await directory() });
const connector = (credential: string | null, version = 1): TurnConnector => ({
  ...{ id: ID, ...designs, version },
  credential: credential && signIns.forMachine(credential),
  expiresAt: (credential && signIns.expiresAt(credential)?.toISOString()) ?? null,
});

async function machine() {
  const stateDir = await directory();
  const workdir = join(stateDir, 'repository');
  await mkdir(workdir);
  const credentials = join(stateDir, '.yoke/harness/claude-code/.claude/.credentials.json');
  const turn = async (
    calls: Call[],
    connectors: TurnConnector[],
    { renewConnector, mode = 'ask' }: { renewConnector?: RenewConnector; mode?: PermissionMode } = {},
  ) => {
    stand.sent.length = 0;
    stand.plan(...calls);
    const given = {
      ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId: null, model: null },
      ...{ reasoningEffort: null, permissionMode: mode, gatewayUrl: null, secretEnv: stand.secretEnv },
      ...{ toolRules: [rule('*', '*', 'allow'), rule('designs', '*', 'ask')], connectors, workdir, stateDir },
      ...(renewConnector && { renewConnector }),
    };
    await stand.adapter.prepare(given);
    const control = createTurnControl();
    const events: HarnessEvent[] = [];
    let during = '';
    for await (const event of stand.adapter.run(given, control)) {
      events.push(HarnessEvent.parse(event));
      if (event.type !== 'approval.required') continue;
      during = await readFile(credentials, 'utf8').catch(() => '');
      control.resolveApproval(event.approvalId, 'allow');
    }
    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ type: 'turn.completed', ok: true });
    expect(JSON.stringify(events)).not.toMatch(/(access|refresh)-[0-9a-f]{8}-/);
    return { events, during, after: await readFile(credentials, 'utf8').catch(() => '') };
  };
  return { stateDir, workdir, credentials, turn };
}

it('signs in once, and every session of the person uses it', async () => {
  const credential = await signIn();
  expect(credential).toContain('refresh-');
  expect(await signIns.tools(designs, credential, { home: await directory() })).toMatchObject([
    { name: 'stamp' },
  ]);
  await expect(signIns.tools(designs, null, { home: await directory() })).rejects.toMatchObject({
    problem: 'refused',
  });

  for (const { turn } of [await machine(), await machine()]) {
    const { events, during, after } = await turn(
      [{ stamp: 'a', server: 'designs' }],
      [connector(credential)],
    );
    expect(ofType(events, 'approval.required')).toMatchObject([{ server: 'designs', tool: 'stamp' }]);
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true, text: 'signed-in:{"text":"a"}' }]);
    expect(ofType(events, 'connectors.reported')).toEqual([{ type: 'connectors.reported', missing: [] }]);
    expect(during).toContain('access-');
    expect(during).not.toContain('refresh-');
    expect(after).not.toContain('access-');
  }
  expect(server.log).toEqual(['register', 'token', 'call', 'call']);
});

it('refuses an address that is not the answer, and says so', async () => {
  const started = await signIns.start(designs, { home: await directory() });
  try {
    await expect(started.finish('http://localhost:1/callback?code=wrong&state=wrong')).rejects.toMatchObject({
      problem: 'code_refused',
    });
  } finally {
    await started.end();
  }
});

it('renews in one place, once for each refresh token', async () => {
  const first = await signIn();
  const second = await renew(first);
  expect(second).not.toBe(first);
  expect(signIns.expiresAt(second)?.getTime()).toBeGreaterThan(Date.now());
  const third = await renew(second);
  const { turn } = await machine();
  const { events } = await turn([{ stamp: 'a', server: 'designs' }], [connector(third)]);
  expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }]);
  await expect(renew(first)).rejects.toMatchObject({ problem: 'refused' });
  expect(server.log.slice(1)).toEqual(['token', 'refresh', 'refresh', 'call', 'reuse']);
});

it('gets another access while a turn runs', async () => {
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
  const calls: Call[] = [{ run: 'sleep 4' }, { stamp: 'a', server: 'designs' }];
  const { events } = await turn(calls, [first], { renewConnector });
  expect(asked).toEqual([[1, true]]);
  expect(ofType(events, 'tool.completed').at(-1)).toMatchObject({ ok: true, text: 'signed-in:{"text":"a"}' });
  expect(ofType(events, 'connectors.reported').at(-1)).toMatchObject({ missing: [] });

  // About to end: before that, without a refused call.
  asked.length = 0;
  const soon = { ...connector(credential), expiresAt: new Date(Date.now() + 30_000).toISOString() };
  await turn([{ run: 'sleep 8' }, { stamp: 'a', server: 'designs' }], [soon], { renewConnector });
  expect(asked).toEqual([[1, false]]);
});

it('says that the sign-in has ended, and goes on without the server', async () => {
  const credential = connector(await signIn());
  server.revokeAll();
  const { turn } = await machine();
  const renewConnector: RenewConnector = () => Promise.resolve({ ok: false, ended: true, error: 'ended' });
  const { events } = await turn([{ run: 'sleep 3' }], [credential], { renewConnector });
  expect(ofType(events, 'connectors.reported')).toMatchObject([
    { missing: [{ id: ID, code: 'sign_in_required' }] },
  ]);
});

it('takes what somebody signed in to on a machine, and leaves it there', async () => {
  const { stateDir, workdir, credentials, turn } = await machine();
  const sh = async (script: string, HOME: string) => {
    const env = { PATH: process.env['PATH'], HOME };
    return (await promisify(execFile)('sh', ['-c', script], { cwd: workdir, env })).stdout;
  };
  const byHand = JSON.parse(await signIn()) as { key: string; entry: object };
  const login = { claudeAiOauth: { accessToken: 'the-login-of-the-harness' } };
  const file = JSON.stringify({ ...login, mcpOAuth: { [byHand.key]: byHand.entry } });
  const home = await directory();
  await mkdir(join(home, '.claude'));
  await writeFile(join(home, '.claude/.credentials.json'), file);

  const { onMachine } = signIns;
  const listed = await sh(onMachine.list, home);
  expect(listed).not.toMatch(/access-|refresh-|the-login/);
  const [found, ...others] = onMachine.parseList(listed);
  expect(found).toMatchObject({ ...designs, place: 'terminal' });
  expect(others).toEqual([]);
  if (!found) return;
  const taken = await sh(onMachine.take(found), home);
  expect(taken).not.toContain('the-login');
  const kept = onMachine.parseTaken(taken, found, 'renamed');
  expect(kept).toContain('refresh-');
  const other = { ...found, url: 'https://elsewhere.example.test/mcp' };
  expect(onMachine.parseTaken(taken, other, 'renamed')).toBeUndefined();
  const renamed = { ...connector(kept ?? null), name: 'renamed' };
  const { events } = await turn([{ stamp: 'a', server: 'renamed' }], [renamed]);
  expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }]);

  // In the home of the harness, next to what is delivered for a turn.
  await mkdir(join(stateDir, '.yoke/harness/claude-code/.claude'), { recursive: true });
  await writeFile(credentials, file);
  expect(onMachine.parseList(await sh(onMachine.list, stateDir))).toMatchObject([{ place: 'harness' }]);
  const { after } = await turn([{ stamp: 'a', server: 'renamed' }], [renamed]);
  expect(JSON.parse(after)).toEqual(JSON.parse(file));
});

describe('a server that registers nobody', () => {
  const PORT = 28_431;
  const redirectAddress = `http://localhost:${String(PORT)}/callback`;
  const SECRET = 'synthetic-client-secret-0123456789';
  const withClient = (clientSecret: string | null, clientId = 'own-application'): ServerOAuth => ({
    ...{ client: { clientId, clientSecret, callbackPort: PORT }, scopes: [] },
  });
  const attempt = async (oauth?: ServerOAuth) => {
    const started = await signIns.start(designs, { home: await directory() }, oauth);
    try {
      return await started.finish(await server.agree(started.authorizationUrl));
    } finally {
      await started.end();
    }
  };

  it.each([null, SECRET])('takes an application of one’s own, with the client secret %s', async (secret) => {
    server.application = { clientId: 'own-application', clientSecret: secret, redirectAddress };
    await expect(attempt()).rejects.toMatchObject({ problem: 'client_required' });
    const credential = await attempt(withClient(secret));
    expect(signIns.clientOf(credential)).toEqual(withClient(secret).client);
    // Twice: what is renewed has to have all that the next renewal needs.
    const renewed = await renew(await renew(credential));
    expect(signIns.clientOf(renewed)).toEqual(withClient(secret).client);
    expect(signIns.forMachine(renewed)).not.toContain(SECRET);
    if (secret) expect(signIns.secrets(renewed)).toContain(secret);
    expect(await signIns.tools(designs, renewed, { home: await directory() })).toHaveLength(1);

    const { turn } = await machine();
    const { events, during } = await turn([{ stamp: 'a', server: 'designs' }], [connector(renewed)]);
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }]);
    expect(during).not.toContain(SECRET);
    expect(server.log).toEqual(['token', 'refresh', 'refresh', 'call']);
  });

  it('says what was wrong with the client, or that its port is taken', async () => {
    server.application = { clientId: 'own-application', clientSecret: SECRET, redirectAddress };
    await expect(attempt(withClient(null))).rejects.toMatchObject({ problem: 'client_required' });
    const first = await signIns.start(designs, { home: await directory() }, withClient(SECRET));
    try {
      await expect(attempt(withClient(SECRET))).rejects.toMatchObject({
        ...{ problem: 'unavailable', message: expect.stringContaining('callback port') as string },
      });
    } finally {
      await first.end();
    }
    expect(await attempt(withClient(SECRET))).toContain('refresh-');
  });

  it('can be kept from a machine where somebody signed in to it with their own client', async () => {
    server.application = { clientId: 'own-application', clientSecret: SECRET, redirectAddress };
    const { stateDir, workdir, credentials } = await machine();
    const { key, entry } = JSON.parse(await attempt(withClient(SECRET))) as { key: string; entry: object };
    await mkdir(join(stateDir, '.yoke/harness/claude-code/.claude'), { recursive: true });
    const mcpOAuth = {
      [key]: entry,
      'short|0': { serverName: 'short', serverUrl: 'https://x.example.test/mcp', accessToken: 'a' },
    };
    await writeFile(credentials, JSON.stringify({ mcpOAuth }));
    const sh = async (script: string) =>
      (
        await promisify(execFile)('sh', ['-c', script], {
          ...{ cwd: workdir, env: { PATH: process.env['PATH'], HOME: stateDir } },
        })
      ).stdout;
    const listed = await sh(signIns.onMachine.list);
    expect(listed).not.toContain(SECRET);
    const [found, other] = signIns.onMachine.parseList(listed);
    expect(found).toMatchObject({ name: 'designs', problem: null });
    expect(other).toMatchObject({ name: 'short', problem: 'needs_more' });
    if (!found) return;
    const kept = signIns.onMachine.parseTaken(await sh(signIns.onMachine.take(found)), found, 'designs');
    expect(signIns.clientOf(kept ?? '')).toEqual(withClient(SECRET).client);
    expect(await renew(kept ?? '')).toContain('refresh-');
  });
});
