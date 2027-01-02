import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import type {
  Approval,
  ConnectorDetail,
  ConnectorHarnessSignInStart,
  ConnectorList,
  KeptMachineSignIn,
  MachineSignIns,
  ServerOAuth,
  Session,
  SessionConnectorView,
  StoredSessionEvent,
} from '@yoke/contracts';
import { dumpDatabase } from '@yoke/db/testing';
import { getHarnessAdapter } from '@yoke/harness-adapters';
import { OAuthMcpServer } from '@yoke/harness-adapters/testing/oauth-mcp';
import { findLeaks } from '@yoke/testing/leaks';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../../../sign-in/src/server.ts';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, notifyMachine, startRuntime } from '../testing/runtime.ts';

// The whole way: the api, the real sign-in service, real runtimes with the fake harness, and a server that
// renews a sign-in once with the same token and ends it at the second time.

/** Every harness can do it now. One that could not must still be refused. */
const unable = vi.hoisted(() => new Set<string>());
vi.mock('@yoke/harness-adapters', async (load) => {
  const original = await load<typeof import('@yoke/harness-adapters')>();
  return {
    ...original,
    getHarnessAdapter: (kind: string) => {
      const adapter = original.getHarnessAdapter(kind);
      return unable.has(kind) ? { ...adapter, serverSignIns: undefined } : adapter;
    },
  };
});

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORG = '/api/v1/orgs/acme';
const TOKEN = 'synthetic-sign-in-token';
let server: OAuthMcpServer;
let url: string;
let service: FastifyInstance;
let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
const serviceLogs: string[] = [];
const runtimeLogs: string[][] = [];
const cleanups: (() => Promise<unknown>)[] = [];
let count = 0;

beforeAll(async () => {
  service = buildServer({
    token: TOKEN,
    logger: { level: 'trace', stream: { write: (line: string) => serviceLogs.push(line) } },
    options: { allowPrivate: true },
  });
  await service.listen({ host: '127.0.0.1', port: 0 });
  api = await startTestApi({
    env: {
      YOKE_SIGN_IN_URL: `http://127.0.0.1:${String((service.server.address() as AddressInfo).port)}`,
      YOKE_SIGN_IN_TOKEN: TOKEN,
    },
  });
  [admin, member, member2] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
  ]);
});
beforeEach(async () => {
  server = new OAuthMcpServer();
  url = await server.start();
  await allow(true);
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  const issued = Object.fromEntries(server.issued.map((value, index) => [`value ${String(index)}`, value]));
  const { secrets: _encrypted, ...tables } = await dumpDatabase(api.db.owner);
  expect(findLeaks(JSON.stringify(tables), issued)).toEqual([]);
  expect(findLeaks([...api.logs, ...serviceLogs, ...runtimeLogs.flat()].join('\n'), issued)).toEqual([]);
  server.stop();
  await api.db.owner.deleteFrom('settings_values').execute();
});
afterAll(async () => {
  await api.close();
  await service.close();
});

const keyed = () => ({ 'idempotency-key': randomUUID() });
async function ask<T>(browser: TestBrowser, method: string, path: string, body?: object): Promise<T> {
  const answer = await browser.call<T>(method, `${ORG}${path}`, body, keyed());
  if (answer.status >= 400) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`);
  return answer.body;
}
const refusal = async (browser: TestBrowser, method: string, path: string, body?: object) => {
  const { status, body: answer } = await browser.call(method, `${ORG}${path}`, body, keyed());
  return [status, answer.error.code];
};
const allow = (value: boolean) =>
  ask(admin, 'PUT', '/settings', {
    scope: 'organization',
    changes: [{ key: 'connector.allowHarness', value }],
  });
const connector = (scope: 'personal' | 'organization', name = `designs-${String(++count)}`) => ({
  ...{ name, displayName: 'Designs', scope, transport: 'http', url, auth: 'oauth' },
  ...{ credentialMode: 'per_user', harnesses: ['fake'] },
});
const create = (browser: TestBrowser, scope: 'personal' | 'organization' = 'personal') =>
  ask<ConnectorDetail>(browser, 'POST', '/connectors', connector(scope));
async function signIn(browser: TestBrowser, { id }: Pick<ConnectorDetail, 'id'>) {
  const path = `/connectors/${id}/harness-sign-ins`;
  const start = await ask<ConnectorHarnessSignInStart>(browser, 'POST', path, { harness: 'fake' });
  const returnAddress = await server.agree(start.authorizationUrl);
  return ask<ConnectorDetail>(browser, 'POST', `${path}/${start.id}`, { returnAddress });
}

const eventsOf = async (session: Session): Promise<StoredSessionEvent[]> => {
  const rows = await api.db.owner
    .selectFrom('events')
    .select('payload')
    .where('session_id', '=', session.id)
    .orderBy('seq')
    .execute();
  return rows.map(({ payload }) => payload);
};
/** A session on a real runtime. */
async function start(connectorIds: string[] = [], browser = member) {
  const session = await api.createSession(browser, { connectorIds });
  const { machine, token } = await bootMachine(api, session.id);
  const { stop, workdir, logs } = await startRuntime(api, token);
  runtimeLogs.push(logs);
  cleanups.push(stop);
  const at = `/sessions/${session.id}`;
  const turn = async (text: string, answer?: object) => {
    const { turnId } = await api.post(browser, session.id, text);
    await notifyMachine(api, machine);
    const mine = async () =>
      (await eventsOf(session)).filter((event) => 'turnId' in event && event.turnId === turnId);
    let asked: Approval | undefined;
    await until(
      async () => {
        const { items } = await ask<{ items: Approval[] }>(browser, 'GET', `${at}/approvals`);
        const open = items.find(({ status }) => status === 'pending');
        if (open && answer) {
          asked = open;
          await ask(browser, 'POST', `${at}/approvals/${open.id}`, answer);
        }
        return (await mine()).some(({ type }) => type === 'turn.completed');
      },
      'the turn to end',
      20_000,
    );
    const events = await mine();
    const results = events.flatMap((event) => (event.type === 'tool.completed' ? [event] : []));
    const availability = events.flatMap((event) => (event.type === 'resource.changed' ? [event] : []));
    return { asked, results, availability };
  };
  const given = async () =>
    (await ask<{ items: SessionConnectorView[] }>(browser, 'GET', `${at}/connectors`)).items;
  return { session, at, turn, given, workdir };
}
const answered = { ok: true, text: 'signed-in:{"text":"a"}' };
const call = (name: string) => `/tool ${name} stamp {"text":"a"}`;

describe('a connector that the harness connects to', () => {
  it('can only be added where the organization allows it', async () => {
    const list = () => ask<ConnectorList>(member, 'GET', '/connectors');
    expect((await list()).offeredHarnesses).toEqual(['fake', 'claude-code', 'codex', 'antigravity']);
    unable.add('codex');
    expect((await list()).offeredHarnesses).toEqual(['fake', 'claude-code', 'antigravity']);
    const other = { ...connector('personal'), harnesses: ['codex'] };
    expect(await refusal(member, 'POST', '/connectors', other)).toEqual([422, 'connector_not_allowed']);
    unable.clear();
    const made = await create(member);
    await allow(false);
    expect((await list()).offeredHarnesses).toEqual([]);
    const refused = [422, 'not_allowed_by_policy'];
    expect(await refusal(member, 'POST', '/connectors', connector('personal'))).toEqual(refused);
    const path = `/connectors/${made.id}/harness-sign-ins`;
    expect(await refusal(member, 'POST', path, { harness: 'fake' })).toEqual(refused);
  });

  it('is signed in to once, and every session of the person uses it', async () => {
    const made = await create(member, 'personal');
    expect(made).toMatchObject({
      needsCredential: true,
      harnesses: [{ harness: 'fake', status: 'signed_out' }],
    });
    expect(made.oauth).toMatchObject({ client: null, scopes: [] });
    const signedIn = await signIn(member, made);
    expect(signedIn).toMatchObject({
      ...{ needsCredential: false, harnesses: [{ status: 'signed_in' }] },
      ...{ discovery: { toolCount: 1, problem: null }, tools: [{ name: 'stamp', effect: 'ask' }] },
    });

    const [one, two] = [await start([made.id]), await start([made.id])];
    expect(await one.given()).toMatchObject([{ harnesses: ['fake'], needsCredential: false }]);
    const first = await one.turn(call(made.name), { decision: 'allow' });
    expect(first.asked).toMatchObject({ connector: made.name, tool: 'stamp', rememberable: true });
    expect(first.results).toMatchObject([answered]);
    expect((await one.turn(call(made.name), { decision: 'deny' })).results).toMatchObject([{ ok: false }]);

    // Remembered within the turn, and only in its own session.
    const twice = `${call(made.name)}\n${call(made.name)}`;
    const remembered = await two.turn(twice, { decision: 'allow', remember: 'session' });
    expect(remembered.results).toMatchObject([answered, answered]);
    const calls = server.log.filter((what) => what === 'call').length;
    expect((await two.turn(call(made.name))).results).toMatchObject([answered]);
    expect(server.log.filter((what) => what === 'call')).toHaveLength(calls + 1);
    expect((await one.turn(call(made.name), { decision: 'deny' })).asked).toBeDefined();

    const audited = (await api.audit()).filter(({ action }) => action === 'connector.call');
    expect(audited.slice(0, 2)).toMatchObject([
      { outcome: 'ok', detail: { connector: made.name, tool: 'stamp', via: 'harness' } },
      { outcome: 'denied' },
    ]);
  });

  it('keeps its sign-in, its answers and its sessions under a new name', async () => {
    const made = await create(member);
    await signIn(member, made);
    const { turn, given } = await start([made.id]);
    const remembered = await turn(call(made.name), { decision: 'allow', remember: 'session' });
    expect(remembered.results).toMatchObject([answered]);

    const path = `/connectors/${made.id}`;
    const renamed = await ask<ConnectorDetail>(member, 'PATCH', path, { displayName: 'Drawings' });
    expect(renamed).toMatchObject({
      ...{ name: made.name, displayName: 'Drawings', needsCredential: false },
      harnesses: [{ status: 'signed_in' }],
    });
    expect(await given()).toMatchObject([{ id: made.id, displayName: 'Drawings', needsCredential: false }]);
    const after = await turn(call(made.name));
    expect(after.asked).toBeUndefined();
    expect(after.results).toMatchObject([answered]);

    // What the conversation says from now on has the new name.
    server.revokeAll();
    expect((await turn(call(made.name))).availability).toMatchObject([
      { resource: { id: made.id, name: 'Drawings' }, problem: { code: 'sign_in_required' } },
    ]);
  });

  it('never renews a sign-in twice, however many sessions want it', async () => {
    const made = await create(member);
    await signIn(member, made);
    const rule = { level: 'connector', tool: 'stamp', effect: 'allow' };
    await ask(member, 'PUT', `/connectors/${made.id}/tool-rules`, rule);
    const sessions = await Promise.all([start([made.id]), start([made.id]), start([made.id])]);
    for (const round of [1, 2, 3]) {
      server.expire();
      const turns = await Promise.all(sessions.map(({ turn }) => turn(call(made.name))));
      for (const { results } of turns) expect(results, String(round)).toMatchObject([answered]);
    }
    expect(server.log).not.toContain('reuse');
    expect(server.log.filter((what) => what === 'refresh')).toHaveLength(3);
  });

  it('tells its person when the sign-in ended, and works after a new one', async () => {
    const made = await create(member);
    await signIn(member, made);
    const { turn, given } = await start([made.id]);
    server.revokeAll();
    const ended = await turn(call(made.name), { decision: 'allow' });
    expect(ended.results).toMatchObject([{ ok: false }]);
    expect(ended.availability).toMatchObject([
      { resource: { id: made.id }, problem: { code: 'sign_in_required' } },
    ]);
    expect(await ask(member, 'GET', `/connectors/${made.id}`)).toMatchObject({
      harnesses: [{ status: 'sign_in_again' }],
    });
    expect(await given()).toMatchObject([{ needsCredential: true }]);
    expect((await turn('hello')).availability).toEqual([]);

    await signIn(member, made);
    const back = await turn(call(made.name), { decision: 'allow' });
    expect(back.results).toMatchObject([answered]);
    expect(back.availability).toMatchObject([{ resource: { id: made.id }, problem: null }]);
  });

  it('is gone from the next turn when the person signs out', async () => {
    const made = await create(member);
    await signIn(member, made);
    const { turn } = await start([made.id]);
    expect((await turn(call(made.name), { decision: 'allow' })).results).toMatchObject([answered]);
    const live = () =>
      api.db.owner
        .selectFrom('secrets')
        .select('id')
        .where('kind', '=', 'connector.harness_sign_in')
        .where('name', '=', made.name)
        .where('revoked_at', 'is', null)
        .execute();
    expect(await live()).toHaveLength(1);
    await ask(member, 'DELETE', `/connectors/${made.id}/harnesses/fake/sign-in`);
    expect(await live()).toEqual([]);
    const calls = server.log.length;
    const without = await turn(call(made.name), { decision: 'allow' });
    expect(server.log).toHaveLength(calls);
    expect(without.availability).toMatchObject([
      { resource: { id: made.id }, problem: { code: 'sign_in_required' } },
    ]);
  });

  it('keeps people apart who use the same one', async () => {
    const shared = await create(admin, 'organization');
    await signIn(member, shared);
    const seen = await ask<ConnectorDetail>(member2, 'GET', `/connectors/${shared.id}`);
    expect(seen).toMatchObject({ needsCredential: true, harnesses: [{ status: 'signed_out' }] });

    const path = `/connectors/${shared.id}/harness-sign-ins`;
    const theirs = await ask<ConnectorHarnessSignInStart>(member2, 'POST', path, { harness: 'fake' });
    const returnAddress = await server.agree(theirs.authorizationUrl);
    const finish = { returnAddress };
    expect(await refusal(member, 'POST', `${path}/${theirs.id}`, finish)).toEqual([404, 'not_found']);
    expect(await refusal(member, 'DELETE', `${path}/${theirs.id}`)).toEqual([404, 'not_found']);
    await ask(member2, 'POST', `${path}/${theirs.id}`, finish);
    expect(await refusal(member2, 'POST', `${path}/${theirs.id}`, finish)).toEqual([404, 'not_found']);

    const own = await create(member);
    expect(
      await refusal(member2, 'POST', `/connectors/${own.id}/harness-sign-ins`, { harness: 'fake' }),
    ).toEqual([404, 'not_found']);

    // The session of somebody who never signed in goes without it.
    const third = await start([shared.id], admin);
    expect(await third.given()).toMatchObject([{ needsCredential: true }]);
    const calls = server.log.length;
    await third.turn(call(shared.name), { decision: 'allow' });
    expect(server.log).toHaveLength(calls);
  });

  it('follows the rules of the organization', async () => {
    const shared = await create(admin, 'organization');
    await signIn(member, shared);
    const { turn } = await start([shared.id]);
    const rule = (effect: string) => ({ level: 'connector', tool: 'stamp', effect });
    await ask(admin, 'PUT', `/connectors/${shared.id}/tool-rules`, rule('deny'));
    const calls = server.log.length;
    expect((await turn(call(shared.name))).results).toMatchObject([{ ok: false }]);
    expect(server.log.slice(calls)).not.toContain('call');
    await ask(admin, 'PATCH', `/connectors/${shared.id}`, { status: 'disabled' });
    expect((await turn('hello')).availability).toMatchObject([{ problem: { code: 'disabled' } }]);
  });

  it('says what kind of server is at an address', async () => {
    const check = (address: string) => ask(member, 'POST', '/connector-address-checks', { url: address });
    expect(await check(url)).toEqual({ kind: 'sign_in' });
    expect(server.log).toEqual([]);
    expect(await check('http://127.0.0.1:1/mcp')).toEqual({ kind: 'unreachable' });
    expect(await check(url.replace('/mcp', '/nothing'))).toEqual({ kind: 'unknown' });
  });
});

describe('a server that registers nobody', () => {
  const callbackPort = 28_431;
  const redirectAddress = `http://localhost:${String(callbackPort)}/callback`;
  const clientSecret = 'synthetic-client-secret-0123456789';
  const client = { clientId: 'own-application', clientSecret, callbackPort };
  beforeEach(() => {
    server.application = { clientId: client.clientId, clientSecret, redirectAddress };
    server.issued.push(clientSecret);
  });

  it('is signed in to with a client that somebody entered', async () => {
    const check = { url };
    expect(await ask(member, 'POST', '/connector-address-checks', check)).toEqual({
      kind: 'own_application',
    });
    const shared = await create(admin, 'organization');
    const path = `/connectors/${shared.id}`;
    const body = { harness: 'fake' };
    const failed = await member.call('POST', `${ORG}${path}/harness-sign-ins`, body, keyed());
    expect(failed).toMatchObject({
      status: 422,
      body: { error: { code: 'harness_sign_in_failed', details: { reason: 'client_required' } } },
    });
    const put = { client, scopes: [] };
    expect((await refusal(member, 'PUT', `${path}/oauth`, put))[0]).toBe(403);
    const { callbackPort: _port, ...portless } = client;
    const invalid = { client: portless, scopes: [] };
    expect(await refusal(admin, 'PUT', `${path}/oauth`, invalid)).toEqual([400, 'validation_failed']);
    // Its program waits at no port.
    const ofAntigravity = { ...connector('personal'), harnesses: ['antigravity'] };
    const { id } = await ask<ConnectorDetail>(member, 'POST', '/connectors', ofAntigravity);
    const own = await ask<ConnectorDetail>(member, 'PUT', `/connectors/${id}/oauth`, invalid);
    expect(own.oauth?.client).toMatchObject({ clientId: client.clientId, callbackPort: null });
    const ofCodex = { ...connector('personal'), harnesses: ['codex'] };
    const { harnesses } = await ask<ConnectorDetail>(member, 'POST', '/connectors', ofCodex);
    expect(harnesses).toMatchObject([
      { callbackPath: expect.stringMatching(/^\/callback\/[\w-]{12}$/) as string },
    ]);
    const saved = await ask<ConnectorDetail>(admin, 'PUT', `${path}/oauth`, put);
    const view = { clientId: client.clientId, source: 'entered', hasSecret: true, callbackPort };
    expect(saved.oauth?.client).toEqual(view);
    expect(JSON.stringify(saved)).not.toContain(clientSecret);
    expect(await refusal(member, 'POST', `${path}/oauth/start`, {})).toEqual([400, 'validation_failed']);

    await signIn(member, shared);
    const { turn } = await start([shared.id]);
    server.expire();
    expect((await turn(call(shared.name), { decision: 'allow' })).results).toMatchObject([answered]);
    expect(server.log).not.toContain('register');

    // Another client ends what was signed in to with this one.
    await ask(admin, 'PUT', `${path}/oauth`, { client: { ...client, clientId: 'other' }, scopes: [] });
    expect(await ask(member, 'GET', path)).toMatchObject({ harnesses: [{ status: 'signed_out' }] });
  });
});

interface ByHand {
  oauth?: ServerOAuth;
  /** What the program did not write down. */
  without?: string[];
}

describe('a sign-in that somebody made on the machine of a session', () => {
  /** As the program of the harness leaves it when a person signs in by hand. */
  async function signInByHand(workdir: string, name: string, { oauth, without = [] }: ByHand = {}) {
    const signIns = getHarnessAdapter('fake').serverSignIns;
    if (!signIns) throw new Error('the fake harness signs in');
    const signing = await signIns.start({ name, url }, { home: workdir }, oauth);
    const credential = await signing.finish(await server.agree(signing.authorizationUrl));
    const { key, entry: all } = JSON.parse(credential) as { key: string; entry: object };
    const entry = Object.fromEntries(Object.entries(all).filter(([field]) => !without.includes(field)));
    const file = join(workdir, '.yoke/harness/fake/.credentials.json');
    await mkdir(dirname(file), { recursive: true });
    const login = { accessToken: 'synthetic-login-of-the-harness' };
    await writeFile(file, JSON.stringify({ claudeAiOauth: login, mcpOAuth: { [key]: entry } }));
  }

  it('can be kept for all their sessions, by nobody else', async () => {
    const { at, workdir, given, turn } = await start();
    await turn('hello');
    await signInByHand(workdir, 'My Designs');
    const path = `${at}/machine-sign-ins`;
    const wanted = { name: 'My Designs', url, place: 'harness' };
    expect(await ask<MachineSignIns>(member, 'GET', path)).toEqual({
      items: [{ ...wanted, problem: null }],
    });
    expect(await refusal(admin, 'POST', path, wanted)).toEqual([403, 'forbidden']);
    expect(await refusal(member2, 'POST', path, wanted)).toEqual([404, 'not_found']);
    expect(await refusal(member, 'POST', path, { ...wanted, name: 'Other' })).toEqual([404, 'not_found']);

    const kept = await ask<KeptMachineSignIn>(member, 'POST', path, wanted);
    expect(kept.created).toBe(true);
    const made = await ask<ConnectorDetail>(member, 'GET', `/connectors/${kept.connectorId}`);
    expect(made).toMatchObject({
      ...{ name: 'my-designs', displayName: 'My Designs', scope: 'personal', url },
      ...{ harnesses: [{ harness: 'fake', status: 'signed_in' }], tools: [{ name: 'stamp' }] },
    });
    expect(await given()).toMatchObject([{ id: made.id }]);

    const fresh = await start([made.id]);
    server.expire();
    expect((await fresh.turn(call(made.name), { decision: 'allow' })).results).toMatchObject([answered]);

    // Once more: the connector for the address is there already.
    await signInByHand(workdir, 'My Designs');
    const again = await ask<KeptMachineSignIn>(member, 'POST', path, wanted);
    expect(again).toEqual({ connectorId: made.id, created: false });

    const audited = (await api.audit()).filter(({ action }) => action === 'connector.harness_signed_in');
    expect(audited.at(-1)).toMatchObject({ detail: { harness: 'fake', via: 'machine' } });
    const { secrets: _encrypted, ...tables } = await dumpDatabase(api.db.owner);
    expect(JSON.stringify(tables)).not.toContain('synthetic-login-of-the-harness');
    const open = api.db.owner.selectFrom('access_grants').select('id').where('ended_at', 'is', null);
    expect(await open.execute()).toEqual([]);

    await allow(false);
    expect(await refusal(member, 'GET', path)).toEqual([422, 'not_allowed_by_policy']);
  });

  it('is kept with the client that it was made with, or not at all', async () => {
    const clientSecret = 'synthetic-client-secret-0123456789';
    const client = { clientId: 'own-application', clientSecret, callbackPort: 28_431 };
    const redirectAddress = 'http://localhost:28431/callback';
    server.application = { clientId: client.clientId, clientSecret, redirectAddress };
    server.issued.push(clientSecret);
    const { at, workdir, turn } = await start();
    await turn('hello');
    const path = `${at}/machine-sign-ins`;
    const oauth = { client, scopes: [] };
    const wanted = { name: 'Messages', url, place: 'harness' };
    const before = (await ask<ConnectorList>(member, 'GET', '/connectors')).items.length;
    for (const without of [['clientId'], ['refreshToken']]) {
      await signInByHand(workdir, 'Messages', { oauth, without });
      expect(await refusal(member, 'POST', path, wanted)).toEqual([400, 'validation_failed']);
    }
    const listed = await ask<MachineSignIns>(member, 'GET', path);
    expect(listed.items).toEqual([{ ...wanted, problem: 'not_renewable' }]);
    expect((await ask<ConnectorList>(member, 'GET', '/connectors')).items).toHaveLength(before);

    await signInByHand(workdir, 'Messages', { oauth });
    const { connectorId } = await ask<KeptMachineSignIn>(member, 'POST', path, wanted);
    const made = await ask<ConnectorDetail>(member, 'GET', `/connectors/${connectorId}`);
    expect(made.oauth?.client).toMatchObject({ clientId: client.clientId, hasSecret: true });
    // It can be renewed, and the person can sign in again on the page.
    const fresh = await start([made.id]);
    server.expire();
    expect((await fresh.turn(call(made.name), { decision: 'allow' })).results).toMatchObject([answered]);
    await ask(member, 'DELETE', `/connectors/${made.id}/harnesses/fake/sign-in`);
    expect(await signIn(member, made)).toMatchObject({ harnesses: [{ status: 'signed_in' }] });
  });
});

it('leaves nothing of a sign-in when the connector goes, or the person', async () => {
  const shared = await create(admin, 'organization');
  const other = await create(admin, 'organization');
  await Promise.all([signIn(member, shared), signIn(member2, shared), signIn(member2, other)]);
  const live = async () => {
    const rows = await api.db.owner
      .selectFrom('secrets')
      .select('name')
      .where('kind', '=', 'connector.harness_sign_in')
      .where('name', 'in', [shared.name, other.name])
      .where('revoked_at', 'is', null)
      .execute();
    return rows.map(({ name }) => name).sort();
  };
  expect(await live()).toEqual([shared.name, shared.name, other.name].sort());
  await ask(admin, 'DELETE', `/connectors/${shared.id}`);
  expect(await live()).toEqual([other.name]);
  const left = await api.db.owner
    .selectFrom('users')
    .select('id')
    .where('email', '=', 'member2@example.test')
    .executeTakeFirstOrThrow();
  await ask(admin, 'DELETE', `/members/${left.id}`);
  expect(await live()).toEqual([]);
  expect(
    await api.db.owner
      .selectFrom('connector_harness_sign_ins')
      .select('user_id')
      .where('connector_id', 'in', [shared.id, other.id])
      .execute(),
  ).toEqual([]);
});
