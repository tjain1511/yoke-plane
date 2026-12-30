import type { NetworkReport, PrivateNetwork } from '@yoke/compute-adapters';
import {
  addNetworkPeer,
  createSecretBinding,
  createSecretSource,
  listMachineNetworks,
  listNetworkPeers,
  lockSecretSources,
  updateSecretSource,
} from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { enqueue } from './jobs/kinds.ts';
import { FakeComputeAdapter } from '@yoke/compute-adapters/testing';
import { Harness, IDLE_SECONDS } from './test-support.ts';

const MARK = 'synthetic-private-key';
const KEY = 'c2VydmVyLXB1YmxpYy1rZXktZm9yLWEtdGVzdC0wMDA=';

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
});
afterAll(() => db.drop());
beforeEach(async () => {
  await db.owner.updateTable('secret_bindings').set({ removed_at: new Date() }).execute();
  await db.owner.deleteFrom('machine_networks').execute();
  await db.owner.deleteFrom('network_peers').execute();
  await resetSessions(db.owner);
});

/** What the machines were last told, by machine key. */
class Machines {
  readonly joined = new Map<string, readonly PrivateNetwork[]>();
  answer: ((network: PrivateNetwork) => NetworkReport) | undefined;
  harness(tenant: TestTenant, { able = true } = {}): Harness {
    return new Harness(db.app, tenant, {
      adapter: (clock) =>
        new FakeComputeAdapter({
          now: () => clock.now(),
          capabilities: { pause: 'disk' },
          ...(able && {
            onJoin: ({ machineKey }, networks) => {
              this.joined.set(machineKey, networks);
              return networks.map((network) => this.answer?.(network) ?? { id: network.id, ok: true });
            },
          }),
        }),
    });
  }
}

let names = 0;
/** A network with `machines` addresses that every session of the tenant joins. */
async function network(h: Harness, machines: number): Promise<string> {
  const now = h.clock.now();
  return h.in(async (trx) => {
    await lockSecretSources(trx, h.tenant);
    const created = await createSecretSource(trx, h.tenant, {
      projectId: null,
      name: `network-${String(++names)}`,
      config: {
        kind: 'vpn_wireguard',
        endpoint: 'vpn.example.test:51820',
        serverPublicKey: KEY,
        routes: ['10.20.0.0/16'],
        firstAddress: '10.70.0.10',
        machines,
        dnsServers: [],
        dnsDomains: [],
      },
      credentialSecretId: null,
      now,
    });
    if (!created.ok) throw new Error(created.error);
    const sourceId = created.value;
    for (let index = 0; index < machines; index++) {
      const address = `10.70.0.${String(10 + index)}`;
      const value = `${MARK}-${h.tenant.organizationId}-${address}`;
      const privateSecretId = await h.secrets.put(trx, h.tenant, {
        kind: 'network_peer',
        name: address,
        value,
      });
      await addNetworkPeer(trx, h.tenant, { sourceId, address, publicKey: KEY, privateSecretId, now });
    }
    const delivery = { type: 'private_network', required: false } as const;
    await createSecretBinding(trx, h.tenant, { sourceId, projectId: null, mode: 'always', delivery, now });
    return sourceId;
  });
}
const networksOf = async (h: Harness, sessionId: string) => {
  const { id } = await h.machine(sessionId);
  return h.in((trx) => listMachineNetworks(trx, h.tenant, id));
};
const update = async (h: Harness, sessionId: string) => {
  const { id: machineId } = await h.machine(sessionId);
  const runAt = h.clock.now();
  await h.in((trx) =>
    enqueue(trx, h.tenant, { kind: 'vm.networks', key: `${machineId}:x`, payload: { machineId }, runAt }),
  );
  await h.drain();
};

it('joins before the runtime starts, with a key that nobody else has', async () => {
  const machines = new Machines();
  const h = machines.harness(acme);
  const sourceId = await network(h, 2);
  const [first, second] = [await h.runningSession(), await h.runningSession()];
  const operations = h.adapter.calls.map(({ operation }) => operation);
  expect(operations.indexOf('joinNetworks')).toBeLessThan(operations.indexOf('bootstrap'));
  const keys = [first, second].map(({ machine }) => machines.joined.get(machine.machineKey)?.[0]?.privateKey);
  expect(new Set(keys).size).toBe(2);
  expect(await networksOf(h, first.sessionId)).toMatchObject([
    { sourceId, state: 'connected', problem: null, routes: ['10.20.0.0/16'] },
  ]);
  const peers = await h.in((trx) => listNetworkPeers(trx, acme, sourceId));
  expect(peers.map(({ inUse }) => inUse)).toEqual([true, true]);
  // The key is nowhere but on the machine and, sealed, in the secret store.
  const audit = [...(await h.audit('machine.network')), ...(await h.audit('secret.resolve'))];
  expect(audit.length).toBeGreaterThan(2);
  expect(JSON.stringify([audit, await h.events(first.sessionId)])).not.toContain(MARK);
});

it('lends an address only while the machine is awake', async () => {
  const machines = new Machines();
  const h = machines.harness(acme);
  await network(h, 1);
  const first = await h.runningSession();
  const second = await h.runningSession();
  // The session goes on without it.
  expect(await networksOf(h, second.sessionId)).toMatchObject([
    { state: 'failed', problem: 'other machines use all 1 of its addresses', address: null },
  ]);
  h.clock.advance(IDLE_SECONDS + 1);
  await h.tick();
  expect((await h.machine(first.sessionId)).status).toBe('paused');
  await h.message(second.sessionId);
  await h.drain();
  await h.connect(second.sessionId);
  expect(await networksOf(h, second.sessionId)).toMatchObject([
    { state: 'connected', address: '10.70.0.10' },
  ]);
});

it('takes a machine out when the connection is turned off, and back in after that', async () => {
  const machines = new Machines();
  const h = machines.harness(acme);
  const sourceId = await network(h, 1);
  const { sessionId, machine } = await h.runningSession();
  const turn = (disabledAt: Date | null) =>
    h.in((trx) =>
      updateSecretSource(trx, acme, { id: sourceId, ownerUserId: null, projectId: null }, { disabledAt }),
    );
  await turn(h.clock.now());
  await update(h, sessionId);
  expect(machines.joined.get(machine.machineKey)).toEqual([]);
  expect(await networksOf(h, sessionId)).toMatchObject([{ state: 'failed', problem: 'it is disabled' }]);
  await turn(null);
  await update(h, sessionId);
  expect(await networksOf(h, sessionId)).toMatchObject([{ state: 'connected' }]);

  await db.owner.updateTable('secret_bindings').set({ removed_at: new Date() }).execute();
  await update(h, sessionId);
  expect(machines.joined.get(machine.machineKey)).toEqual([]);
  expect(await networksOf(h, sessionId)).toEqual([]);
  const [peer] = await h.in((trx) => listNetworkPeers(trx, acme, sourceId));
  expect(peer?.inUse).toBe(false);
});

it('starts the machine all the same when it cannot join, and says why', async () => {
  const machines = new Machines();
  machines.answer = ({ id }) => ({ id, ok: false, problem: 'its server did not answer' });
  const h = machines.harness(acme);
  await network(h, 1);
  const { sessionId } = await h.runningSession();
  expect(await networksOf(h, sessionId)).toMatchObject([
    { state: 'failed', problem: 'its server did not answer' },
  ]);

  const unable = new Machines().harness(acme, { able: false });
  await resetSessions(db.owner).catch(() => undefined);
  const other = await unable.runningSession();
  expect(await networksOf(unable, other.sessionId)).toMatchObject([
    { state: 'failed', problem: expect.stringContaining('compute provider') as string },
  ]);
  expect(unable.calls('joinNetworks')).toBe(0);
});

it('keeps the networks of organizations apart', async () => {
  const machines = new Machines();
  const [ours, theirs] = [machines.harness(acme), machines.harness(globex)];
  const sourceId = await network(theirs, 1);
  const { sessionId, machine } = await ours.runningSession();
  expect(await networksOf(ours, sessionId)).toEqual([]);
  expect(machines.joined.has(machine.machineKey)).toBe(false);
  expect(await ours.in((trx) => listNetworkPeers(trx, acme, sourceId))).toEqual([]);
});
