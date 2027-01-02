import { randomUUID } from 'node:crypto';
import { createSecretSource, hideSession, setMachineNetwork } from '@yoke/db';
import {
  createMigratedDatabase,
  dumpOrganization,
  loadTenants,
  type MigratedDatabase,
  populateTenant,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyMachineEvent } from '../controller/transitions.ts';
import { createHandlers } from '../jobs/handlers.ts';
import { JOB_PAYLOADS, type JobKind } from '../jobs/kinds.ts';
import { BOOT_SECONDS, Harness, IDLE_SECONDS } from '../test-support.ts';

// Rollout gate 1, in the worker: a job says which organization it is for, and its payload names a row.
// A payload that names another organization's row must do nothing.

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
});
afterAll(() => db.drop());
beforeEach(() => resetSessions(db.owner));

/** For each kind a payload of acme that has something to do. */
const WORK: Record<JobKind, (h: Harness) => Promise<Record<string, string | null>>> = {
  'turn.dispatch': (h) => h.session(),
  'session.wake': async (h) => {
    const { sessionId, machine } = await h.runningSession();
    await h.in((trx) => applyMachineEvent(trx, h.deps, acme, machine, 'idle_deadline'));
    await h.in(async (trx) => {
      const pausing = await h.machine(sessionId);
      await applyMachineEvent(trx, h.deps, acme, pausing, 'paused');
    });
    return { sessionId, startAfter: null };
  },
  'session.delete': async (h) => {
    const { sessionId } = await h.runningSession();
    const change = { sessionId, status: 'deleting', now: h.clock.now() } as const;
    await h.in((trx) => hideSession(trx, acme, change));
    return { sessionId };
  },
  'vm.continue_provision': async (h) => {
    const { sessionId } = await h.session();
    h.adapter.failNext('create', 'timeout-before-effect');
    await h.runner().tick();
    return { machineId: await provisioning(h, sessionId) };
  },
  'vm.start_runtime': async (h) => {
    const { sessionId } = await h.session();
    // Only the first job: it leaves the start of the runtime to another.
    const runner = h.runner();
    await runner.tick();
    await runner.settled();
    const { payload } = await db.owner
      .selectFrom('jobs')
      .select('payload')
      .where('kind', '=', 'vm.start_runtime')
      .executeTakeFirstOrThrow();
    return { ...(payload as Record<string, string>), sessionId };
  },
  'vm.boot_timeout': async (h) => {
    const { sessionId } = await h.session();
    await h.drain();
    h.clock.advance(BOOT_SECONDS);
    return { machineId: (await h.machine(sessionId)).id };
  },
  'vm.rearm_backstop': async (h) => ({ machineId: (await h.runningSession()).machine.id }),
  // The machine is in a network that no binding of its session names any more.
  'vm.networks': async (h) => {
    const { machine } = await h.runningSession();
    const now = h.clock.now();
    const config = {
      kind: 'vpn_wireguard',
      endpoint: 'vpn.example.test:51820',
      serverPublicKey: 'c2VydmVyLXB1YmxpYy1rZXktZm9yLWEtdGVzdC0wMDA=',
      routes: ['10.20.0.0/16'],
      firstAddress: '10.70.0.10',
      machines: 1,
      dnsServers: [],
      dnsDomains: [],
    } as const;
    await h.in(async (trx) => {
      const source = await createSecretSource(trx, acme, {
        projectId: null,
        name: 'Network',
        config: { ...config, routes: [...config.routes], dnsServers: [], dnsDomains: [] },
        credentialSecretId: null,
        now,
      });
      if (!source.ok) throw new Error(source.error);
      const network = { machineId: machine.id, sourceId: source.value, routes: [], now };
      await setMachineNetwork(trx, acme, { ...network, state: 'connected' });
    });
    return { machineId: machine.id };
  },
  'vm.pause': async (h) => {
    const { machine } = await h.runningSession();
    h.clock.advance(IDLE_SECONDS);
    return { machineId: machine.id };
  },
  'vm.destroy': async (h) => ({ machineId: (await h.runningSession()).machine.id, reason: 'user_ended' }),
  'event.deliver': async (h) => {
    await populateTenant(db.app, acme, h.clock.now());
    const { id } = await db.owner.selectFrom('event_deliveries').select('id').executeTakeFirstOrThrow();
    return { deliveryId: id };
  },
};
const provisioning = async (h: Harness, sessionId: string): Promise<string> => {
  await expect.poll(async () => (await h.machine(sessionId)).status).toBe('provisioning');
  return (await h.machine(sessionId)).id;
};

describe('gate 1: tenant isolation in jobs', () => {
  it.each(Object.keys(JOB_PAYLOADS) as JobKind[])(
    '%s does nothing with a row of another organization',
    async (kind) => {
      const h = new Harness(db.app, acme);
      let sent = 0;
      const deps = {
        ...h.deps,
        sendEvent: () => {
          sent++;
          return Promise.resolve({ ok: true as const, responseStatus: 200 });
        },
      };
      const handler = createHandlers(deps)[kind];
      const payload = await WORK[kind](h);
      const before = await dumpOrganization(db.owner, acme.organizationId);
      const calls = h.adapter.calls.length;
      const run = async (organizationId: string) => {
        const now = h.clock.now();
        const job = { id: randomUUID(), organizationId, kind, key: 'gate', payload, runAt: now };
        const claimed = { ...job, attempts: 1, workerId: 'gate', leasedUntil: now };
        await handler.run(claimed).catch(() => undefined);
        await handler.onGiveUp?.(claimed, 'gate');
      };
      await run(globex.organizationId);
      expect(await dumpOrganization(db.owner, acme.organizationId)).toEqual(before);
      expect(h.adapter.calls).toHaveLength(calls);
      expect(sent).toBe(0);

      // The same payload in the right organization does have an effect.
      await run(acme.organizationId);
      const after = await dumpOrganization(db.owner, acme.organizationId);
      const acted = h.adapter.calls.length > calls || sent > 0;
      expect(acted || JSON.stringify(after) !== JSON.stringify(before)).toBe(true);
    },
  );
});
