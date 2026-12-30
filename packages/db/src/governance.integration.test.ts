import type { SettingEntry, SettingKey } from '@yoke/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acceptInvitations,
  closeFinishedUsage,
  countBusySessions,
  createInvitation,
  deleteMember,
  findOrCreateUser,
  getPlatformSettings,
  getSettingsAt,
  listHeldBelow,
  listInvitations,
  listMembers,
  listSettingLayers,
  listSettingsHistory,
  listUsage,
  listUserOrganizations,
  lockSettings,
  revokeInvitation,
  type ScopeRef,
  setMachineStatus,
  setMemberRole,
  sumRunningSeconds,
  writePlatformSettings,
  writeSettings,
} from './repositories/index.ts';
import type { Trx } from './tenancy.ts';
import { withTenant } from './tenancy.ts';
import {
  createMigratedDatabase,
  createTestSession,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from './testing.ts';

const now = new Date('2030-01-31T23:00:00.000Z');
const later = (seconds: number) => new Date(now.getTime() + seconds * 1000);
const IDLE = 'session.idleTimeoutSeconds';
const QUOTA = 'quota.maxConcurrentSessionsPerUser';

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
const inTenant = <T>(tenant: TestTenant, fn: (trx: Trx) => Promise<T>) => withTenant(db.app, tenant, fn);

beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
});
afterAll(() => db.drop());

describe('settings', () => {
  beforeEach(async () => {
    await db.owner.deleteFrom('settings_values').execute();
    await db.owner.deleteFrom('settings_changes').execute();
  });

  const organization = (tenant: TestTenant): ScopeRef => ({
    scope: 'organization',
    scopeId: tenant.organizationId,
  });
  const set = (
    place: ScopeRef,
    key: SettingKey,
    before: SettingEntry | null,
    after: SettingEntry | null,
    tenant = acme,
  ) =>
    inTenant(tenant, async (trx) => {
      await lockSettings(trx);
      return writeSettings(trx, tenant, { ...place, changes: [{ key, before, after }], now });
    });

  it('keeps apart no value and the value null', async () => {
    const entries = async () => (await inTenant(acme, (trx) => listSettingLayers(trx, acme)))[1]?.entries;
    await set(organization(acme), QUOTA, null, { value: null, locked: true });
    expect(await entries()).toEqual({ [QUOTA]: { value: null, locked: true } });
    await set(organization(acme), QUOTA, null, { locked: false, cap: 3 });
    expect(await entries()).toEqual({ [QUOTA]: { locked: false, cap: 3 } });
    await set(organization(acme), QUOTA, null, null);
    expect(await entries()).toEqual({});
  });

  it('reads only the scopes that apply, and never another tenant', async () => {
    const project: ScopeRef = { scope: 'project', scopeId: acme.projectId };
    const user: ScopeRef = { scope: 'user', scopeId: acme.userId };
    await set(project, IDLE, null, { value: 5, locked: false });
    await set(user, IDLE, null, { value: 6, locked: false });
    await set(organization(globex), IDLE, null, { value: 7, locked: false }, globex);
    const layers = await inTenant(acme, (trx) =>
      listSettingLayers(trx, acme, { projectId: acme.projectId, userId: acme.userId }),
    );
    expect(layers.map(({ scope, entries }) => [scope, entries[IDLE]?.value])).toEqual([
      ['platform', undefined],
      ['organization', undefined],
      ['project', 5],
      ['user', 6],
    ]);
    const held = await inTenant(acme, (trx) => listHeldBelow(trx, acme, organization(acme), [IDLE]));
    expect(held).toMatchObject({ projects: [{ value: 5 }], users: [{ value: 6 }] });
  });

  it('gives the platform its own rows, which every tenant reads and none can write directly', async () => {
    await db.app.transaction().execute(async (trx) => {
      const after = { value: 60, locked: true, cap: 90 };
      await writePlatformSettings(trx, {
        actorUserId: acme.userId,
        changes: [
          { key: IDLE, before: null, after },
          { key: QUOTA, before: null, after: { value: null, locked: false } },
        ],
        now,
      });
    });
    const expected = {
      [IDLE]: { value: 60, locked: true, cap: 90 },
      [QUOTA]: { value: null, locked: false },
    };
    expect((await getPlatformSettings(db.app)).entries).toEqual(expected);
    const [platform] = await inTenant(globex, (trx) => listSettingLayers(trx, globex));
    expect(platform).toEqual({ scope: 'platform', entries: expected });
    const direct = inTenant(acme, (trx) => trx.deleteFrom('settings_values').execute());
    await direct;
    expect((await getPlatformSettings(db.app)).entries).toEqual(expected);
    await db.app.transaction().execute(async (trx) => {
      const { items } = await listSettingsHistory(trx, null, { limit: 10 });
      expect(items).toMatchObject([{ scope: 'platform', scopeId: null, actorUserId: acme.userId }]);
      expect(items[0]?.changes).toHaveLength(2);
      await set(
        { scope: 'project', scopeId: globex.projectId },
        IDLE,
        null,
        { value: 80, locked: false },
        globex,
      );
      const held = await listHeldBelow(trx, null, null, [IDLE]);
      expect(held.projects).toMatchObject([{ key: IDLE, value: 80 }]);
    });
  });

  it('knows its history page by page, and how things were', async () => {
    const place = organization(acme);
    const first = await set(place, IDLE, null, { value: 1, locked: false });
    await set({ scope: 'user', scopeId: acme.userId }, IDLE, null, { value: 9, locked: false });
    const third = await set(place, QUOTA, null, { value: 2, locked: false });
    await set(place, IDLE, { value: 1, locked: false }, { value: 3, locked: true });
    const read = (cursor?: string) =>
      inTenant(acme, (trx) => listSettingsHistory(trx, acme, { place, cursor, limit: 2 }));
    const page = await read();
    expect(page.items.map(({ changes }) => changes)).toEqual([
      [{ key: IDLE, before: { value: 1, locked: false }, after: { value: 3, locked: true } }],
      [{ key: QUOTA, before: null, after: { value: 2, locked: false } }],
    ]);
    expect(page.items[0]?.actor?.email).toBe('admin@example.test');
    const rest = await read(page.nextCursor ?? '');
    expect(rest).toMatchObject({ items: [{ id: first }], nextCursor: null });
    await expect(read('x')).rejects.toThrow('cursor');

    const at = (id: string, to: 'before' | 'after') =>
      inTenant(acme, async (trx) => (await getSettingsAt(trx, acme, id, to))?.entries);
    expect(await at(first, 'after')).toEqual([
      { key: QUOTA, entry: null },
      { key: IDLE, entry: { value: 1, locked: false } },
    ]);
    expect(await at(first, 'before')).toEqual([
      { key: IDLE, entry: null },
      { key: QUOTA, entry: null },
    ]);
    expect(await at(third, 'after')).toEqual([{ key: IDLE, entry: { value: 1, locked: false } }]);
    expect(await inTenant(globex, (trx) => getSettingsAt(trx, globex, first, 'after'))).toBeUndefined();
  });
});

describe('usage', () => {
  beforeEach(() => resetSessions(db.owner));

  it('records a machine by state, once however often it is told, and splits it by period', async () => {
    const { sessionId, machine } = await createTestSession(db.app, acme, now);
    const move = (
      from: Parameters<typeof setMachineStatus>[2]['from'],
      to: Parameters<typeof setMachineStatus>[2]['to'],
      seconds: number,
    ) =>
      inTenant(acme, (trx) =>
        setMachineStatus(trx, acme, { machineId: machine.id, from, to, now: later(seconds) }),
      );
    const records = () => db.owner.selectFrom('usage_records').selectAll().execute();
    expect(await records()).toEqual([]);
    await move('requested', 'provisioning', 0);
    await move('provisioning', 'booting', 10);
    await move('booting', 'running', 60);
    // A stale repeat changes nothing.
    expect((await move('booting', 'running', 70)).ok).toBe(false);
    await move('running', 'pausing', 1000);
    await move('pausing', 'paused', 1800);
    await move('paused', 'resuming', 5400);
    await move('resuming', 'running', 5410);
    expect(await records()).toMatchObject([
      { session_id: sessionId, harness: 'fake', provider_kind: 'local', ended_at: null },
    ]);
    const running = (from: number, to: number, at: number) =>
      inTenant(acme, (trx) =>
        sumRunningSeconds(trx, acme, { from: later(from), to: later(to), now: later(at) }),
      );
    // Paused from 1800 to 5400; still running at 6000.
    expect(await running(0, 100_000, 6000)).toBe(1800 + 600);
    // The month ends at 3600.
    expect(await running(0, 3600, 6000)).toBe(1800);
    expect(await running(3600, 100_000, 6000)).toBe(600);
    await move('running', 'destroying', 6000);
    await move('destroying', 'destroyed', 6100);
    expect(await running(0, 100_000, 50_000)).toBe(1800 + 700);
    expect((await records())[0]?.ended_at).toEqual(later(6100));
    expect(await db.owner.selectFrom('usage_segments').selectAll().execute()).toHaveLength(3);

    const period = { from: later(0), to: later(100_000), now: later(100_000) };
    const lines = await inTenant(acme, (trx) => listUsage(trx, acme, { ...period, groupBy: 'user' }));
    expect(lines).toEqual([
      {
        key: acme.userId,
        label: 'admin',
        profileId: acme.profileId,
        runningSeconds: 2500,
        pausedSeconds: 3600,
        machines: 1,
        turns: expect.any(Number) as number,
      },
    ]);
    const other = await inTenant(globex, (trx) => listUsage(trx, globex, { ...period, groupBy: 'user' }));
    expect(other).toEqual([]);
  });

  it('closes the record of a machine that ended behind its back', async () => {
    const { machine } = await createTestSession(db.app, acme, now);
    await inTenant(acme, (trx) =>
      setMachineStatus(trx, acme, { machineId: machine.id, from: 'requested', to: 'provisioning', now }),
    );
    expect(await closeFinishedUsage(db.app)).toBe(0);
    await db.owner
      .updateTable('session_vms')
      .set({ status: 'destroyed', destroyed_at: later(40), status_changed_at: later(40) })
      .execute();
    expect(await closeFinishedUsage(db.app)).toBe(1);
    expect(await closeFinishedUsage(db.app)).toBe(0);
    const open = await db.owner.selectFrom('usage_segments').selectAll().execute();
    expect(open).toMatchObject([{ ended_at: later(40) }]);
  });

  it('counts sessions that have a machine or wait for one', async () => {
    const { sessionId, machine, turnId } = await createTestSession(db.app, acme, now);
    const count = (exceptSessionId?: string) =>
      inTenant(acme, (trx) => countBusySessions(trx, acme, { userId: acme.userId, exceptSessionId }));
    expect(await count()).toEqual({ organization: 1, user: 1 });
    expect(await count(sessionId)).toEqual({ organization: 0, user: 0 });
    await db.owner
      .updateTable('session_vms')
      .set({ status: 'failed' })
      .where('id', '=', machine.id)
      .execute();
    expect(await count()).toEqual({ organization: 1, user: 1 });
    await db.owner.updateTable('turns').set({ status: 'failed' }).where('id', '=', turnId).execute();
    expect(await count()).toEqual({ organization: 0, user: 0 });
  });
});

describe('members and invitations', () => {
  it('makes a member of whoever has the invited address, once', async () => {
    const email = 'Newcomer@example.test';
    const expiresAt = new Date(now.getTime() + 60_000);
    const invite = (tenant: TestTenant) =>
      inTenant(tenant, (trx) => createInvitation(trx, tenant, { email, role: 'viewer', now, expiresAt }));
    const first = await invite(acme);
    expect(first.ok).toBe(true);
    expect(await invite(acme)).toEqual({ ok: false, error: 'already_invited' });
    const second = await invite(globex);
    if (!second.ok) throw new Error(second.error);
    const revoked = { invitationId: second.value.id, now };
    expect(await inTenant(globex, (trx) => revokeInvitation(trx, globex, revoked))).toBe(true);
    expect(await inTenant(globex, (trx) => revokeInvitation(trx, globex, revoked))).toBe(false);

    const identity = { issuer: 'i', subject: 's', email: email.toLowerCase(), displayName: 'New' };
    const user = await findOrCreateUser(db.app, identity);
    if (!user.ok) throw new Error(user.error);
    const accept = () => acceptInvitations(db.app, { userId: user.value.id, email: identity.email, now });
    expect(await accept()).toMatchObject([{ organizationId: acme.organizationId, role: 'viewer' }]);
    expect(await accept()).toEqual([]);
    expect(await listUserOrganizations(db.app, user.value.id)).toMatchObject([
      { slug: 'acme', role: 'viewer' },
    ]);
    expect(await invite(acme)).toEqual({ ok: false, error: 'already_member' });
    const { items } = await inTenant(acme, (trx) => listInvitations(trx, acme, { limit: 5, now }));
    expect(items).toMatchObject([{ email, status: 'accepted', invitedBy: { displayName: 'admin' } }]);

    await inTenant(acme, (trx) => setMemberRole(trx, acme, { userId: user.value.id, role: 'admin' }));
    expect(await listUserOrganizations(db.app, user.value.id)).toMatchObject([{ role: 'admin' }]);
    await inTenant(acme, (trx) => deleteMember(trx, acme, user.value.id));
    expect(await listUserOrganizations(db.app, user.value.id)).toEqual([]);
  });

  it('ignores an invitation from the moment it expires, and lets the address be invited again', async () => {
    const email = 'late@example.test';
    const at = (seconds: number) => new Date(now.getTime() + seconds * 1000);
    const invite = (from: number, until: number) =>
      inTenant(acme, (trx) =>
        createInvitation(trx, acme, { email, role: 'viewer', now: at(from), expiresAt: at(until) }),
      );
    const list = async (seconds: number) => {
      const query = { limit: 50, now: at(seconds) };
      const { items } = await inTenant(acme, (trx) => listInvitations(trx, acme, query));
      return items.filter((item) => item.email === email).map(({ status }) => status);
    };
    const user = await findOrCreateUser(db.app, { issuer: 'i', subject: 'late', email, displayName: 'Late' });
    if (!user.ok) throw new Error(user.error);
    const accept = (seconds: number) =>
      acceptInvitations(db.app, { userId: user.value.id, email, now: at(seconds) });

    const first = await invite(0, 60);
    if (!first.ok) throw new Error(first.error);
    expect(await invite(59, 120)).toEqual({ ok: false, error: 'already_invited' });
    expect(await list(59)).toEqual(['pending']);
    expect(await list(60)).toEqual(['expired']);
    expect(await accept(60)).toEqual([]);
    const revoke = { invitationId: first.value.id, now: at(60) };
    expect(await inTenant(acme, (trx) => revokeInvitation(trx, acme, revoke))).toBe(false);

    // Also when two people do it at once.
    const again = await Promise.all([invite(60, 120), invite(60, 120)]);
    expect(again.map(({ ok }) => ok).sort()).toEqual([false, true]);
    expect(await list(60)).toEqual(['pending', 'expired']);
    const stored = await db.owner
      .selectFrom('invitations')
      .select(['status', 'resolved_at', 'resolved_by'])
      .where('id', '=', first.value.id)
      .executeTakeFirst();
    expect(stored).toEqual({ status: 'expired', resolved_at: at(60), resolved_by: null });

    expect(await accept(119)).toMatchObject([{ organizationId: acme.organizationId, role: 'viewer' }]);
    expect(await list(500)).toEqual(['accepted', 'expired']);
    await inTenant(acme, (trx) => deleteMember(trx, acme, user.value.id));
  });

  it('lists members with their last activity, page by page', async () => {
    await resetSessions(db.owner);
    await createTestSession(db.app, acme, now);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await inTenant(acme, (trx) => listMembers(trx, acme, { cursor, limit: 2 }));
      for (const { user, lastActiveAt } of page.items) {
        seen.push(user.email);
        expect(lastActiveAt).toBe(user.id === acme.userId ? now.toISOString() : null);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen.sort()).toEqual([
      'admin@example.test',
      'member2@example.test',
      'member@example.test',
      'viewer@example.test',
    ]);
  });
});
