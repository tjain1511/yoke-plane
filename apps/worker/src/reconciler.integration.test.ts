import { randomUUID } from 'node:crypto';
import {
  ComputeRejectedError,
  type MachineObservation,
  type MachineRef,
  type ProviderContext,
} from '@yoke/compute-adapters';
import { FakeComputeAdapter } from '@yoke/compute-adapters/testing';
import { beginProfileRemoval, finishProfileRemoval, type JsonObject } from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Reconciler } from './controller/reconciler.ts';
import { clockTick } from './controller/clock.ts';
import {
  ALERT_SECONDS,
  GRACE_SECONDS,
  Harness,
  type HarnessOptions,
  LIFETIME_SECONDS,
} from './test-support.ts';

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
});
afterAll(() => db.drop());
beforeEach(() => resetSessions(db.owner));

const harness = () => new Harness(db.app, acme);
const create = (h: Harness, machineKey: string) =>
  h.adapter.create(h.ctx, { machineKey, lifetimeDeadlineAt: h.clock.now() });
const keys = (h: Harness) => h.adapter.inventory().map(({ ref }) => ref.machineKey);

describe('reconciler (M1-26)', () => {
  it('destroys orphans with our key, but no young one and nothing else', async () => {
    const h = harness();
    const orphan = `${randomUUID()}:1`;
    const foreign = ['someone-elses-machine', randomUUID(), `${randomUUID()}:0`];
    for (const key of [orphan, ...foreign]) await create(h, key);
    const { machine } = await h.runningSession();
    const reconciler = new Reconciler(h.deps);
    await reconciler.tick();
    expect(keys(h)).toContain(orphan);

    h.clock.advance(GRACE_SECONDS);
    await reconciler.tick();
    expect(keys(h).sort()).toEqual([...foreign, machine.machineKey].sort());
    expect(await h.audit('cleanup.orphan_destroyed')).toEqual([
      { machineKey: orphan, profileId: acme.profileId },
    ]);
  });

  it('destroys a machine whose row says it is destroyed', async () => {
    const h = harness();
    const { machine } = await h.runningSession();
    h.clock.advance(LIFETIME_SECONDS);
    await clockTick(h.deps);
    await h.drain();
    await create(h, machine.machineKey);
    h.clock.advance(GRACE_SECONDS);
    await new Reconciler(h.deps).tick();
    expect(keys(h)).toEqual([]);
  });

  it("does not take another tenant's machine for an orphan", async () => {
    const h = harness();
    const other = new Harness(db.app, globex, { adapter: () => h.adapter });
    const { sessionId } = await other.session();
    await other.drain();
    const { machineKey } = await other.machine(sessionId);
    // As if the provider reported it under the wrong profile.
    await h.adapter.destroy(h.ctx, { machineKey, providerId: '' });
    await create(h, machineKey);
    h.clock.advance(GRACE_SECONDS);
    await new Reconciler(h.deps).tick();
    expect(keys(h)).toEqual([machineKey]);
  });

  it('declares a machine lost when the provider no longer has it, and fails its turn', async () => {
    const h = harness();
    const { sessionId, machine } = await h.runningSession();
    const turnId = await h.message(sessionId);
    await h.setTurn(turnId, 'dispatched', 'running');
    await h.adapter.destroy(h.ctx, { machineKey: machine.machineKey, providerId: '' });
    await new Reconciler(h.deps).tick();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', failure: 'machine_lost' });
    expect(await h.turn(turnId)).toMatchObject({ status: 'failed', error: 'machine_lost' });
    expect(await h.events(sessionId)).toContainEqual({
      v: 1,
      type: 'turn.failed',
      turnId,
      error: 'machine_lost',
    });
    expect(await h.audit('machine.destroy')).toEqual([expect.objectContaining({ reason: 'machine_lost' })]);
  });

  it('tears down a machine in which nothing runs any more', async () => {
    class Stopped extends FakeComputeAdapter {
      override async get(ctx: ProviderContext, ref: MachineRef): Promise<MachineObservation | null> {
        const machine = await super.get(ctx, ref);
        return machine && { ...machine, state: 'stopped' };
      }
    }
    const h = new Harness(db.app, acme, { adapter: (clock) => new Stopped({ now: () => clock.now() }) });
    const { sessionId } = await h.runningSession();
    await new Reconciler(h.deps).tick();
    expect((await h.machine(sessionId)).status).toBe('destroying');
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', failure: 'machine_lost' });
    expect(h.adapter.inventory()).toEqual([]);
  });

  it('retries a teardown nobody works on, and reports one that takes too long once', async () => {
    const h = harness();
    const { sessionId } = await h.runningSession();
    const reconciler = new Reconciler(h.deps);
    h.clock.advance(LIFETIME_SECONDS);
    h.adapter.failNext('destroy', 'timeout-before-effect');
    await clockTick(h.deps);
    await h.drain();
    await db.owner.deleteFrom('jobs').execute();

    for (let round = 0; round < 3; round++) {
      h.adapter.failNext('destroy', 'timeout-before-effect');
      await reconciler.tick();
      await h.drain();
      expect((await h.machine(sessionId)).status).toBe('destroying');
      expect(await h.audit('cleanup.stuck')).toHaveLength(round < 1 ? 0 : 1);
      h.clock.advance(ALERT_SECONDS + 1);
    }
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('destroyed');
    expect(h.adapter.inventory()).toEqual([]);
  });

  it('keeps checking the other machines when one check fails', async () => {
    const h = harness();
    const lost = [await h.runningSession(), await h.runningSession()];
    for (const { machine } of lost) {
      await h.adapter.destroy(h.ctx, { machineKey: machine.machineKey, providerId: '' });
    }
    h.adapter.failNext('get', 'timeout-before-effect');
    await new Reconciler(h.deps).tick();
    const statuses = await Promise.all(
      lost.map(async ({ sessionId }) => (await h.machine(sessionId)).status),
    );
    expect(statuses.sort()).toEqual(['destroyed', 'running']);
  });
});

describe('cleanup of a deleted provider profile', () => {
  /** One provider account that all profiles share, with regions that are listed one by one. */
  class Account extends FakeComputeAdapter {
    readonly regions = new Map<string, unknown>();
    readonly lists: ProviderContext[] = [];
    readonly refusing = new Set<unknown>();
    keepsMachines = false;
    onList: (ctx: ProviderContext) => Promise<void> = () => Promise.resolve();

    override async destroy(ctx: ProviderContext, ref: MachineRef): Promise<void> {
      if (!this.keepsMachines) await super.destroy(ctx, ref);
    }

    override async *list(ctx: ProviderContext): AsyncGenerator<MachineObservation> {
      const { region } = ctx.profile.config;
      this.lists.push(ctx);
      await this.onList(ctx);
      if (this.refusing.has(region)) {
        throw new ComputeRejectedError(`key ${ctx.credentials['apiKey'] ?? ''} was refused`);
      }
      for (const machine of this.inventory()) {
        if (this.regions.get(machine.ref.machineKey) === region) yield machine;
      }
    }
  }

  const setUp = (options: Pick<HarnessOptions, 'credentials'> = {}) => {
    const account = new Account({ now: () => h.clock.now() });
    const h: Harness = new Harness(db.app, acme, { ...options, adapter: () => account });
    const reconciler = new Reconciler(h.deps);
    const add = async (region: string, machineKey = `${randomUUID()}:1`) => {
      await create(h, machineKey);
      account.regions.set(machineKey, region);
      return machineKey;
    };
    const remove = async (versions: { config?: JsonObject; apiKey?: string; draft?: boolean }[]) => {
      const { profileId } = await h.profile(versions);
      await h.in((trx) => beginProfileRemoval(trx, acme, { profileId, now: h.clock.now() }));
      return profileId;
    };
    const listed = (profileId: string) =>
      account.lists.filter(({ profile }) => profile.id === profileId).map(({ profile }) => profile.config);
    return { h, account, reconciler, add, remove, listed };
  };
  const stateOf = async (profileId: string) => {
    const { removed_at, removal_error } = await db.owner
      .selectFrom('provider_profiles')
      .select(['removed_at', 'removal_error'])
      .where('id', '=', profileId)
      .executeTakeFirstOrThrow();
    const secrets = await db.owner
      .selectFrom('secrets')
      .select('revoked_at')
      .where('id', 'in', (query) =>
        query
          .selectFrom('provider_profile_versions')
          .select('credential_secret_id')
          .$narrowType<{ credential_secret_id: string }>()
          .where('profile_id', '=', profileId),
      )
      .execute();
    return {
      removed: removed_at !== null,
      error: removal_error,
      revoked: secrets.map(({ revoked_at }) => revoked_at !== null),
    };
  };

  // What a test left unfinished would be cleaned up in the next one.
  beforeEach(() =>
    db.owner
      .updateTable('provider_profiles')
      .set({ removed_at: new Date() })
      .where('removing_at', 'is not', null)
      .execute(),
  );

  it('ends after the grace period, without orphans and then without credentials', async () => {
    const { h, reconciler, add, remove } = setUp();
    const orphan = await add('a');
    h.clock.advance(1);
    const profileId = await remove([
      { config: { region: 'a' }, apiKey: 'key-1' },
      { config: { region: 'a' }, apiKey: 'key-2' },
    ]);
    h.clock.advance(GRACE_SECONDS - 1);
    // Old enough to go, but the removal is not old enough to end.
    await reconciler.tick();
    expect(keys(h)).toEqual([]);
    expect(await stateOf(profileId)).toEqual({ removed: false, error: null, revoked: [false, false] });

    // One that a slow provider made after all.
    await add('a', orphan);
    h.clock.advance(GRACE_SECONDS);
    await reconciler.tick();
    expect(keys(h)).toEqual([]);
    expect(await stateOf(profileId)).toEqual({ removed: true, error: null, revoked: [true, true] });
    const audited = await db.owner
      .selectFrom('audit_log')
      .select(['actor_kind', 'actor_user_id', 'target_type', 'target_id', 'outcome', 'detail'])
      .where('action', '=', 'provider_profile.removed')
      .execute();
    expect(audited).toEqual([
      {
        ...{ actor_kind: 'system', actor_user_id: null, outcome: 'ok' },
        ...{ target_type: 'provider_profile', target_id: profileId },
        detail: { kind: 'daytona', name: expect.stringMatching(/^profile-/) as string },
      },
    ]);

    await reconciler.tick();
    expect(await h.audit('provider_profile.removed')).toHaveLength(1);
  });

  it('lists every configuration that ever worked once, and waits for all of them', async () => {
    const { h, account, reconciler, add, remove, listed } = setUp();
    const orphans = [await add('a'), await add('b')];
    const profileId = await remove([
      { config: { region: 'a' }, apiKey: 'key-of-a' },
      { config: { region: 'b' } },
      { config: { region: 'b' } },
      { config: { region: 'never-worked' }, draft: true },
    ]);
    h.clock.advance(GRACE_SECONDS);
    account.refusing.add('a');
    await reconciler.tick();
    expect(listed(profileId)).toEqual([{ region: 'b' }, { region: 'a' }]);
    expect(keys(h)).toEqual([orphans[0]]);
    const error = 'key [redacted] was refused';
    expect(await stateOf(profileId)).toEqual({ removed: false, error, revoked: [false] });

    account.refusing.clear();
    await reconciler.tick();
    expect(keys(h)).toEqual([]);
    expect(await stateOf(profileId)).toEqual({ removed: true, error: null, revoked: [true] });
  });

  it('keeps the credentials while an orphan cannot be destroyed', async () => {
    const { h, reconciler, add, remove } = setUp();
    const orphan = await add('a');
    const profileId = await remove([{ config: { region: 'a' }, apiKey: 'key' }]);
    h.clock.advance(GRACE_SECONDS);
    h.adapter.failNext('destroy', 'timeout-before-effect');
    await reconciler.tick();
    expect(keys(h)).toEqual([orphan]);
    expect(await stateOf(profileId)).toEqual({
      ...{ removed: false, error: 'destroy timed out', revoked: [false] },
    });
    await reconciler.tick();
    expect(keys(h)).toEqual([]);
    expect(await stateOf(profileId)).toEqual({ removed: true, error: null, revoked: [true] });
  });

  it('names the machine that the provider still lists', async () => {
    const { h, account, reconciler, add, remove } = setUp();
    const orphan = await add('a');
    const profileId = await remove([{ config: { region: 'a' }, apiKey: 'key' }]);
    h.clock.advance(GRACE_SECONDS);
    account.keepsMachines = true;
    await reconciler.tick();
    const error = `the provider still lists machine ${orphan}`;
    expect(await stateOf(profileId)).toEqual({ removed: false, error, revoked: [false] });
  });

  const UNEXPECTED = 'The cleanup failed unexpectedly. It will be tried again.';

  it('does not blame the credentials when the database fails', async () => {
    const resolve = () => Promise.reject(new Error('the connection to the database ended'));
    const { h, reconciler, remove } = setUp({ credentials: { resolve } });
    const profileId = await remove([{ config: { region: 'a' }, apiKey: 'key' }]);
    h.clock.advance(GRACE_SECONDS);
    await reconciler.tick();
    expect(await stateOf(profileId)).toEqual({ removed: false, error: UNEXPECTED, revoked: [false] });
  });

  it('keeps the text of an error that nobody foresaw to the log', async () => {
    const { h, account, reconciler, remove } = setUp();
    const profileId = await remove([{ config: { region: 'a' }, apiKey: 'key' }]);
    h.clock.advance(GRACE_SECONDS);
    account.onList = () => Promise.reject(new TypeError('internal detail'));
    await reconciler.tick();
    expect(await stateOf(profileId)).toEqual({ removed: false, error: UNEXPECTED, revoked: [false] });
  });

  it('waits for a machine that is too young to judge', async () => {
    const { h, reconciler, add, remove } = setUp();
    const profileId = await remove([{ config: { region: 'a' }, apiKey: 'key' }]);
    h.clock.advance(GRACE_SECONDS);
    const young = await add('a');
    await reconciler.tick();
    expect(keys(h)).toEqual([young]);
    expect(await stateOf(profileId)).toEqual({ removed: false, error: null, revoked: [false] });
    h.clock.advance(GRACE_SECONDS);
    await reconciler.tick();
    expect(keys(h)).toEqual([]);
    expect((await stateOf(profileId)).removed).toBe(true);
  });

  it.each([
    ['young', 0],
    ['old', GRACE_SECONDS],
  ])("neither waits for nor touches another profile's %s machine", async (_age, seconds) => {
    const { h, account, reconciler, remove } = setUp();
    const profileId = await remove([{ config: { region: 'a' }, apiKey: 'key' }]);
    h.clock.advance(GRACE_SECONDS);
    const { machine } = await h.runningSession();
    account.regions.set(machine.machineKey, 'a');
    h.clock.advance(seconds);
    await reconciler.tick();
    expect(keys(h)).toEqual([machine.machineKey]);
    expect(await stateOf(profileId)).toEqual({ removed: true, error: null, revoked: [true] });
  });

  it('says that a credential cannot be read, until it can', async () => {
    const { h, reconciler, remove, listed } = setUp();
    const profileId = await remove([{ config: { region: 'a' }, apiKey: 'key' }]);
    const secrets = db.owner
      .selectFrom('provider_profile_versions')
      .select('credential_secret_id')
      .$narrowType<{ credential_secret_id: string }>()
      .where('profile_id', '=', profileId);
    const { wrapped_key } = await db.owner
      .selectFrom('secrets')
      .select('wrapped_key')
      .where('id', 'in', secrets)
      .executeTakeFirstOrThrow();
    const wrap = (value: typeof wrapped_key) =>
      db.owner.updateTable('secrets').set({ wrapped_key: value }).where('id', 'in', secrets).execute();
    await wrap(Buffer.from('damaged'));
    h.clock.advance(GRACE_SECONDS - 1);
    await reconciler.tick();
    const error = 'The stored credentials cannot be used: the secret cannot be read';
    expect(await stateOf(profileId)).toEqual({ removed: false, error, revoked: [false] });
    expect(listed(profileId)).toEqual([]);

    await wrap(wrapped_key);
    await reconciler.tick();
    expect(await stateOf(profileId)).toEqual({ removed: false, error: null, revoked: [false] });
    h.clock.advance(1);
    await reconciler.tick();
    expect((await stateOf(profileId)).removed).toBe(true);
  });

  it('does not count a listing that began before the grace period was over', async () => {
    const { h, account, reconciler, remove, listed } = setUp();
    const profileId = await remove([{ config: { region: 'a' } }]);
    account.onList = ({ profile }) => {
      if (profile.id === profileId) h.clock.advance(GRACE_SECONDS);
      return Promise.resolve();
    };
    await reconciler.tick();
    expect(listed(profileId)).toHaveLength(1);
    expect((await stateOf(profileId)).removed).toBe(false);
  });

  it('leaves it at that when somebody ended the removal meanwhile', async () => {
    const { h, account, reconciler, remove, listed } = setUp();
    const profileId = await remove([{ config: { region: 'a' } }]);
    h.clock.advance(GRACE_SECONDS);
    account.onList = async ({ profile }) => {
      if (profile.id !== profileId) return;
      await h.in((trx) => finishProfileRemoval(trx, acme, { profileId, now: h.clock.now() }));
    };
    await reconciler.tick();
    expect(listed(profileId)).toHaveLength(1);
    expect((await stateOf(profileId)).removed).toBe(true);
    expect(await h.audit('provider_profile.removed')).toEqual([]);
  });

  it('keeps the credentials while a machine of the profile is live', async () => {
    const { h, reconciler, remove, listed } = setUp();
    const profileId = await remove([{ config: { region: 'a' }, apiKey: 'key' }]);
    const { machine } = await h.runningSession();
    const versionOf = (id: string) =>
      db.owner.selectFrom('provider_profile_versions').select('id').where('profile_id', '=', id).limit(1);
    await db.owner
      .updateTable('session_vms')
      .set({ profile_version_id: versionOf(profileId) })
      .where('id', '=', machine.id)
      .execute();
    h.clock.advance(GRACE_SECONDS);
    await reconciler.tick();
    expect(listed(profileId)).toHaveLength(1);
    expect(keys(h)).toEqual([machine.machineKey]);
    expect(await stateOf(profileId)).toEqual({ removed: false, error: null, revoked: [false] });
  });
});
