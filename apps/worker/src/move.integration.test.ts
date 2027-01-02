import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ComputeAdapter,
  ComputeRejectedError,
  ComputeTimeoutError,
  getComputeAdapter,
  listLocalMachines,
} from '@yoke/compute-adapters';
import { listUsage, lockSession, newId } from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { type Fault, injectFaults } from '@yoke/testing/faults';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { moveSession } from '../../api/src/session-move.ts';
import { Reconciler } from './controller/reconciler.ts';
import { ALERT_SECONDS, GRACE_SECONDS, Harness, LIFETIME_SECONDS } from './test-support.ts';

// Two profiles of the local provider, each with machines of its own, and what the api does by its own
// code. The machines are real processes; faults are injected around the adapters.

const CONFIG = {
  ...{ YOKE_ENV: 'development', YOKE_ENABLED_HARNESSES: ['fake'], YOKE_ALLOW_STORED_SUBSCRIPTIONS: false },
  ...{ YOKE_IDLE_TIMEOUT_SECONDS: 120, YOKE_MAX_LIFETIME_SECONDS: 600 },
  ...{ YOKE_APPROVAL_TIMEOUT_SECONDS: 60, YOKE_RESTORE_BUDGET_CHARS: 100_000 },
} satisfies Parameters<typeof moveSession>[1];

let db: MigratedDatabase;
let acme: TestTenant;
/** The second profile, and its version. */
let there: { id: string; versionId: string };
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme } = await loadTenants(db.owner));
  there = { id: newId(), versionId: newId() };
  const { organizationId } = acme;
  await db.owner
    .insertInto('provider_profiles')
    .values({
      id: there.id,
      organization_id: organizationId,
      kind: 'local',
      name: 'there',
      current_version: 1,
    })
    .execute();
  await db.owner
    .insertInto('provider_profile_versions')
    .values({
      ...{ id: there.versionId, organization_id: organizationId, profile_id: there.id, version: 1 },
      ...{ config: '{}', capabilities: '{"isolation":"process"}', validated_at: new Date(), problems: '[]' },
    })
    .execute();
});
afterAll(() => db.drop());

/** One provider account: its machines, and faults around its adapter. */
function provider(baseDir: string) {
  const adapter = getComputeAdapter('local', {
    local: { baseDir, killGraceMs: 500, runtimeCommand: ['sleep', '600'] },
  });
  const faults = injectFaults<ComputeAdapter>(adapter, { streams: ['list'] });
  return { baseDir, adapter, faults };
}
type Provider = ReturnType<typeof provider>;

let h: Harness;
let old: Provider;
let next: Provider;
beforeEach(async () => {
  await resetSessions(db.owner);
  h = new Harness(db.app, acme);
  old = provider(await mkdtemp(join(tmpdir(), 'yoke-move-old-')));
  next = provider(await mkdtemp(join(tmpdir(), 'yoke-move-new-')));
  // Both are of the same kind, so the profile has to tell which adapter it is.
  const of = (profileId: string) => (profileId === there.id ? next : old).faults.proxy;
  const route: ComputeAdapter = {
    kind: 'local',
    capabilities: (ctx) => of(ctx.profile.id).capabilities(ctx),
    validateProfile: (ctx) => of(ctx.profile.id).validateProfile(ctx),
    create: (ctx, input) => of(ctx.profile.id).create(ctx, input),
    bootstrap: (ctx, ...rest) => of(ctx.profile.id).bootstrap(ctx, ...rest),
    pause: (ctx, ref) => of(ctx.profile.id).pause(ctx, ref),
    resume: (ctx, ...rest) => of(ctx.profile.id).resume(ctx, ...rest),
    destroy: (ctx, ref) => of(ctx.profile.id).destroy(ctx, ref),
    get: (ctx, ref) => of(ctx.profile.id).get(ctx, ref),
    size: (ctx, ref) => of(ctx.profile.id).size(ctx, ref),
    rearmBackstop: (ctx, ...rest) => of(ctx.profile.id).rearmBackstop(ctx, ...rest),
    list: (ctx) => of(ctx.profile.id).list(ctx),
  };
  h.deps.adapterFor = () => route;
});
afterEach(async () => {
  for (const { adapter, baseDir } of [old, next]) {
    for await (const { ref } of listLocalMachines(baseDir)) await adapter.destroy(h.ctx, ref);
    await rm(baseDir, { recursive: true, force: true });
  }
});

const keysAt = async ({ baseDir }: Provider): Promise<string[]> => {
  const keys: string[] = [];
  for await (const { ref } of listLocalMachines(baseDir)) keys.push(ref.machineKey);
  return keys;
};
const move = (sessionId: string, to = there.id) =>
  h.in(async (trx) => {
    const session = await lockSession(trx, acme, sessionId);
    if (!session) throw new Error('no session');
    const call = { trx, ctx: acme, now: h.clock.now() };
    return moveSession(call, CONFIG, session, { providerProfileId: to });
  });
const rows = () => db.owner.selectFrom('session_vms').selectAll().orderBy('generation').execute();
const statuses = async () => (await rows()).map(({ status }) => status);
const finish = async (sessionId: string, turnId: string) => {
  await h.connect(sessionId);
  await h.setTurn(turnId, 'dispatched', 'running', 'completed');
};
const lost = () => new ComputeTimeoutError('synthetic: no answer');
const FAIL: Fault = { kind: 'fail', error: lost };

describe('moving a session to another provider profile (M9-03)', { timeout: 60_000 }, () => {
  it('destroys the old machine now, and makes one at the new provider with the next message', async () => {
    const { sessionId, machine } = await h.runningSession();
    await move(sessionId);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ id: machine.id, status: 'destroyed', failure: null });
    expect([await keysAt(old), await keysAt(next)]).toEqual([[], []]);
    expect(await h.audit('machine.destroyed')).toEqual([expect.objectContaining({ reason: 'moved' })]);

    const turnId = await h.message(sessionId);
    await h.drain();
    expect([await keysAt(old), await keysAt(next)]).toEqual([[], [`${sessionId}:2`]]);
    expect(await h.machine(sessionId)).toMatchObject({
      ...{ generation: 2, status: 'booting', profileVersionId: there.versionId, harnessSessionRef: null },
    });
    await finish(sessionId, turnId);
    expect((await h.turn(turnId)).status).toBe('completed');
  });

  it('counts machine time and turns where they were used', async () => {
    const { sessionId, turnId: first } = await h.runningSession();
    const generationOf = (id: string, generation: number) =>
      db.owner.updateTable('turns').set({ generation }).where('id', '=', id).execute();
    await generationOf(first, 1);
    const from = new Date(h.clock.now().getTime() - 60_000);
    h.clock.advance(100);
    await move(sessionId);
    await h.drain();
    h.clock.advance(1000);
    const second = await h.message(sessionId);
    await h.drain();
    await finish(sessionId, second);
    await generationOf(second, 2);
    h.clock.advance(40);
    const now = h.clock.now();
    const to = new Date(now.getTime() + 3_600_000);
    const lines = await h.in((trx) => listUsage(trx, acme, { from, to, now, groupBy: 'profile' }));
    const byProfile = lines.map(({ key, runningSeconds, machines, turns }) => [
      key,
      Math.round(runningSeconds),
      machines,
      turns,
    ]);
    expect(byProfile.sort()).toEqual(
      [
        [acme.profileId, 100, 1, 1],
        [there.id, 40, 1, 1],
      ].sort(),
    );
  });

  it('stays usable while the old provider fails, and forgets nothing there', async () => {
    const { sessionId, machine } = await h.runningSession();
    old.faults.inject('destroy', FAIL);
    old.faults.inject('destroy', { kind: 'ignore' });
    await move(sessionId);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ id: machine.id, status: 'destroying' });

    const turnId = await h.message(sessionId);
    await h.drain();
    expect(await statuses()).toEqual(['destroying', 'booting']);
    expect([await keysAt(old), await keysAt(next)]).toEqual([[`${sessionId}:1`], [`${sessionId}:2`]]);
    await finish(sessionId, turnId);

    // Even with its job lost, the reconciler comes back to it, and says when it takes too long.
    await db.owner.deleteFrom('jobs').execute();
    h.clock.advance(ALERT_SECONDS + 1);
    await h.heartbeat();
    const reconciler = new Reconciler(h.deps);
    await reconciler.tick();
    await h.drain();
    expect(await h.audit('cleanup.stuck')).toEqual([expect.objectContaining({ generation: 1 })]);
    expect(await statuses()).toEqual(['destroying', 'running']);
    h.clock.advance(GRACE_SECONDS);
    await h.heartbeat();
    await h.drain();
    expect(await statuses()).toEqual(['destroyed', 'running']);
    expect([await keysAt(old), await keysAt(next)]).toEqual([[], [`${sessionId}:2`]]);
    // Its end is no business of the machine and the turns that came after it.
    expect((await h.turn(turnId)).status).toBe('completed');
    expect(old.faults.pending()).toBe(0);
  });

  it('can try again, or go back, when the new provider makes no machine', async () => {
    const { sessionId } = await h.runningSession();
    await move(sessionId);
    next.faults.inject('create', { kind: 'fail', error: () => new ComputeRejectedError('no capacity') });
    const refused = await h.message(sessionId);
    await h.drain();
    expect(await h.turn(refused)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('no capacity') as string,
    });
    expect(await statuses()).toEqual(['destroyed', 'failed']);

    next.faults.inject('create', { kind: 'lose-answer', error: lost });
    const slow = await h.message(sessionId);
    await h.drain();
    h.clock.advance(10);
    await h.drain();
    expect(await statuses()).toEqual(['destroyed', 'failed', 'booting']);
    expect(await keysAt(next)).toEqual([`${sessionId}:3`]);
    await finish(sessionId, slow);

    await move(sessionId, acme.profileId);
    const back = await h.message(sessionId);
    await h.drain();
    expect(await statuses()).toEqual(['destroyed', 'failed', 'destroyed', 'booting']);
    expect([await keysAt(old), await keysAt(next)]).toEqual([[`${sessionId}:4`], []]);
    await finish(sessionId, back);
  });

  it('leaves nothing anywhere once the lifetime of the last machine is over', async () => {
    const { sessionId } = await h.runningSession();
    await move(sessionId);
    const turnId = await h.message(sessionId);
    await h.drain();
    await finish(sessionId, turnId);
    h.clock.advance(LIFETIME_SECONDS);
    await h.tick();
    expect(await statuses()).toEqual(['destroyed', 'destroyed']);
    expect([await keysAt(old), await keysAt(next)]).toEqual([[], []]);
  });
});
