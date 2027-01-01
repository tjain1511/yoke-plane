import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  MachineNetworkList,
  NetworkPeerList,
  SecretBindingView,
  SecretSourceView,
} from '@yoke/contracts';
import { setMachineNetwork, withTenant } from '@yoke/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from './testing/api.ts';
import { bootMachine, currentMachine, notifyMachine, startRuntime } from './testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const SERVER_KEY = 'c2VydmVyLXB1YmxpYy1rZXktZm9yLWEtdGVzdC0wMDA=';
const CONFIG = {
  kind: 'vpn_wireguard',
  endpoint: '127.0.0.1:9',
  serverPublicKey: SERVER_KEY,
  routes: ['10.20.0.0/16'],
  firstAddress: '10.70.0.10',
  machines: 2,
};

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
beforeAll(async () => {
  api = await startTestApi();
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
});
afterAll(() => api.close());

async function ask<T>(browser: TestBrowser, method: string, path: string, body?: object): Promise<T> {
  const answer = await browser.call<T>(method, `${ORG}${path}`, body);
  if (answer.status >= 400) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`);
  return answer.body;
}
const create = (config: object = CONFIG, more: object = {}) =>
  ask<SecretSourceView>(admin, 'POST', '/secret-sources', {
    name: `network-${randomUUID().slice(0, 8)}`,
    config,
    ...more,
  });
const peersOf = async (id: string) =>
  (await ask<NetworkPeerList>(admin, 'GET', `/secret-sources/${id}/peers`)).items;
const jobs = (machineId: string) =>
  api.db.owner
    .selectFrom('jobs')
    .select('id')
    .where('kind', '=', 'vm.networks')
    .where('key', 'like', `${machineId}:%`)
    .execute();

describe('a private network', () => {
  it('has a key for each machine, which stays while its address does', async () => {
    const source = await create();
    expect(source).toMatchObject({ credential: null, identity: null });
    const peers = await peersOf(source.id);
    expect(peers).toMatchObject([
      { address: '10.70.0.10', inUse: false },
      { address: '10.70.0.11', inUse: false },
    ]);
    const config = { ...CONFIG, firstAddress: '10.70.0.11', machines: 3 };
    await ask(admin, 'PUT', `/secret-sources/${source.id}/configuration`, { config });
    const next = await peersOf(source.id);
    expect(next.map(({ address }) => address)).toEqual(['10.70.0.11', '10.70.0.12', '10.70.0.13']);
    expect(next[0]).toEqual(peers[1]);
    const stored = () =>
      api.db.owner
        .selectFrom('secrets')
        .select('id')
        .where('name', 'like', `${source.name} %`)
        .where('revoked_at', 'is', null)
        .execute();
    expect(await stored()).toHaveLength(3);
    const asMember = async () =>
      (await member.call('GET', `${ORG}/secret-sources/${source.id}/peers`)).status;
    expect(await asMember()).toBe(403);
    await ask(admin, 'DELETE', `/secret-sources/${source.id}`);
    expect(await stored()).toHaveLength(0);
    expect(await asMember()).toBe(404);
  });

  it('says that nobody answers, and is joined, not read', async () => {
    const source = await create();
    const checked = await ask<SecretSourceView>(admin, 'POST', `/secret-sources/${source.id}/validate`);
    expect(checked.validation.problem).toContain('the server did not answer');
    const bind = (delivery: object) =>
      admin.call('POST', `${ORG}/secret-bindings`, { sourceId: source.id, mode: 'optional', delivery });
    expect((await bind({ type: 'environment', variables: { KEY: 'value' } })).status).toBe(400);
    expect((await bind({ type: 'private_network' })).status).toBe(201);
    await ask(admin, 'DELETE', `/secret-sources/${source.id}`);
  });

  it('holds turns back that need it, until the machine has joined or could not', async () => {
    const source = await create();
    const binding = await ask<SecretBindingView>(admin, 'POST', '/secret-bindings', {
      sourceId: source.id,
      mode: 'optional',
      delivery: { type: 'private_network', required: true },
    });
    const session = await api.createSession(member, { secretBindingIds: [binding.id] });
    const { token, machine } = await bootMachine(api, session.id);
    const client = await startRuntime(api, token);
    const statusOf = async (turnId: string) =>
      api.db.owner
        .selectFrom('turns')
        .select(['status', 'error'])
        .where('id', '=', turnId)
        .executeTakeFirstOrThrow();
    const send = async () => {
      const { turnId } = await api.post(member, session.id, 'hello');
      await notifyMachine(api, await currentMachine(api, session.id));
      return turnId;
    };
    /** What the worker writes down. */
    const joined = async (state: { state: 'connected' } | { state: 'failed'; problem: string }) => {
      const network = { machineId: machine.id, sourceId: source.id, routes: CONFIG.routes, now: new Date() };
      await withTenant(api.db.app, api.acme, (trx) =>
        setMachineNetwork(trx, api.acme, { ...network, ...state }),
      );
      await notifyMachine(api, await currentMachine(api, session.id));
    };
    const networks = () => ask<MachineNetworkList>(member, 'GET', `/sessions/${session.id}/networks`);

    const first = await send();
    await until(async () => (await jobs(machine.id)).length > 0, 'the worker to be asked');
    await sleep(200);
    expect((await statusOf(first)).status).toBe('queued');
    await joined({ state: 'connected' });
    await until(async () => (await statusOf(first)).status === 'completed', 'the turn to end');
    expect((await networks()).items).toMatchObject([
      { name: source.name, state: 'connected', required: true, routes: CONFIG.routes },
    ]);

    await joined({ state: 'failed', problem: 'its server did not answer' });
    const before = (await jobs(machine.id)).length;
    const second = await send();
    await until(async () => (await statusOf(second)).status === 'failed', 'the turn to fail');
    expect((await statusOf(second)).error).toBe(
      `The connection "${source.name}" cannot be used: its server did not answer. The machine tries again now.`,
    );
    expect((await jobs(machine.id)).length).toBeGreaterThan(before);

    // Where the settings say so, no turn waits for a network, and the conversation says what is missing.
    const settle = (change: object) =>
      ask(admin, 'PUT', '/settings', {
        scope: 'organization',
        changes: [{ key: 'connections.whenUnavailable', ...change }],
      });
    await settle({ value: 'continue' });
    const third = await send();
    await until(async () => (await statusOf(third)).status === 'completed', 'the turn to end');
    const lines = await api.db.owner
      .selectFrom('events')
      .select('payload')
      .where('turn_id', '=', third)
      .where('type', '=', 'resource.changed')
      .execute();
    expect(lines.map(({ payload }) => payload)).toMatchObject([
      {
        resource: { kind: 'connection', id: source.id, name: source.name },
        problem: { code: 'unavailable', reason: 'its server did not answer' },
      },
    ]);
    await settle({ clear: true });

    // A machine that joined leaves when the connection is turned off.
    const known = (await jobs(machine.id)).length;
    await ask(admin, 'PATCH', `/secret-sources/${source.id}`, { status: 'disabled' });
    expect((await jobs(machine.id)).length).toBeGreaterThan(known);
    await client.stop();
    await ask(admin, 'DELETE', `/secret-sources/${source.id}`);
  });
});
