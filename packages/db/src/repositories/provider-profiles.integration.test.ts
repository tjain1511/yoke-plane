import type { ComputeKind, SettingKey } from '@yoke/contracts';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seed } from '../seed.ts';
import { type TenantContext, type Trx, withTenant } from '../tenancy.ts';
import {
  createMigratedDatabase,
  createTestSession,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  sessionInput,
  type TestTenant,
} from '../testing.ts';
import { newId } from '../values.ts';
import {
  addProviderProfileVersion,
  appendAudit,
  beginProfileRemoval,
  createProviderProfile,
  createSession,
  createWebhookEndpoint,
  eraseProviderProfile,
  finishProfileRemoval,
  getProviderProfile,
  getProviderProfileVersion,
  getProviderRefs,
  getRemovalFacts,
  getRemovingProfile,
  getSession,
  getSessionProviderProfile,
  hasReplacedCredentials,
  insertSecret,
  listProviderProfileRefs,
  listProviderProfiles,
  listProviderProfileVersions,
  listRemovingProfiles,
  listUsage,
  lockProviderProfileForRemoval,
  type ProviderProfile,
  setRemovalError,
  shareProviderProfile,
  updateWebhookEndpoint,
  writeSettings,
} from './index.ts';

const now = new Date();
const later = new Date(now.getTime() + 60_000);

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe('removing provider profiles', () => {
  let db: MigratedDatabase;
  let acme: TestTenant;
  let globex: TestTenant;
  let names = 0;

  beforeAll(async () => {
    db = await createMigratedDatabase();
    ({ acme, globex } = await loadTenants(db.owner));
  });
  beforeEach(() => resetSessions(db.owner));
  afterAll(() => db.drop());

  const as = <T>(tenant: TenantContext, fn: (trx: Trx) => Promise<T>) => withTenant(db.app, tenant, fn);
  const inAcme = <T>(fn: (trx: Trx) => Promise<T>) => as(acme, fn);

  const addSecret = async (trx: Trx): Promise<string> => {
    const id = newId();
    const sealed = {
      keyId: 'k',
      wrappedKey: Buffer.from('w'),
      nonce: Buffer.from('n'),
      ciphertext: Buffer.from('x'),
    };
    await insertSecret(trx, acme, {
      ...{ id, ownerUserId: null, kind: 'synthetic', name: 'synthetic', version: 1, now },
      ...{ fingerprint: '00000000', sealed },
    });
    return id;
  };

  /** A profile with one version for each credential. Its current version is the first. */
  const addProfile = (credentials: readonly (string | null)[] = [null]): Promise<ProviderProfile> =>
    inAcme(async (trx) => {
      const kind: ComputeKind = 'daytona';
      const created = await createProviderProfile(trx, acme, {
        kind,
        name: `profile-${String(++names)}`,
        now,
      });
      if (!created.ok) throw new Error(created.error);
      const profileId = created.value.id;
      for (const credentialSecretId of credentials) {
        await addProviderProfileVersion(trx, acme, { profileId, config: {}, credentialSecretId, now });
      }
      const profile = await getProviderProfile(trx, acme, profileId);
      if (!profile) throw new Error('fixture failed');
      return profile;
    });
  const on = (profile: ProviderProfile): TestTenant => ({
    ...acme,
    profileId: profile.id,
    profileVersionId: profile.versionId,
  });
  const addWebhook = (providerProfileId: string, name: string, enabled = true) =>
    inAcme(async (trx) =>
      createWebhookEndpoint(trx, acme, {
        name,
        projectId: acme.projectId,
        harness: 'fake',
        harnessAccountId: null,
        harnessAccountPoolId: null,
        providerProfileId,
        connectorIds: [],
        repository: null,
        promptTemplate: 'x',
        mode: 'new_session',
        conversationKeyPath: null,
        signatureScheme: 'yoke_v1',
        deliveryIdHeader: 'Yoke-Delivery-Id',
        storePayloadExcerpt: false,
        rateLimitPerMinute: 1,
        enabled,
        secretId: await addSecret(trx),
        now,
      }),
    );
  const factsOf = (profileId: string) => inAcme((trx) => getRemovalFacts(trx, acme, profileId));
  const begin = (profileId: string) => inAcme((trx) => beginProfileRemoval(trx, acme, { profileId, now }));
  const finish = (profileId: string) =>
    inAcme((trx) => finishProfileRemoval(trx, acme, { profileId, now: later }));

  const UNUSED = {
    liveMachines: 0,
    openTurns: 0,
    webhooks: [],
    settings: [],
    referenced: false,
    everHadMachine: false,
  };

  it('hides a profile that is removing, and one that is removed, from everything but history', async () => {
    const profile = await addProfile();
    const { sessionId } = await createTestSession(db.app, on(profile), now);
    const check = () =>
      inAcme(async (trx) => {
        expect((await listProviderProfiles(trx, acme)).map(({ id }) => id)).not.toContain(profile.id);
        expect(await getProviderProfile(trx, acme, profile.id)).toBeUndefined();
        expect(await listProviderProfileVersions(trx, acme, profile.id)).toEqual([]);
        expect(await shareProviderProfile(trx, acme, profile.id)).toBe(false);

        const old = { id: profile.id, name: profile.name, removed: true, disabled: true };
        expect(await getProviderProfileVersion(trx, acme, profile.versionId)).toMatchObject(old);
        expect(await getSessionProviderProfile(trx, acme, sessionId)).toMatchObject(old);
        const ref = { id: profile.id, kind: 'daytona', name: profile.name };
        expect(await getProviderRefs(trx, acme, [profile.id])).toEqual(new Map([[profile.id, ref]]));
        expect((await getSession(trx, acme, sessionId))?.provider).toEqual(ref);
        const from = new Date(now.getTime() - 60_000);
        const usage = await listUsage(trx, acme, { from, to: later, now: later, groupBy: 'profile' });
        expect(usage).toMatchObject([{ key: profile.id, label: profile.name, turns: 1 }]);
      });
    expect(profile.removed).toBe(false);
    await begin(profile.id);
    await check();
    await finish(profile.id);
    await check();
  });

  it('knows the removed profile of a session that was given no version', async () => {
    const profile = await addProfile();
    const { sessionId } = await createTestSession(db.app, on(profile), now);
    await db.owner
      .updateTable('sessions')
      .set({ provider_profile_version_id: null })
      .where('id', '=', sessionId)
      .execute();
    await finish(profile.id);
    expect(await inAcme((trx) => getSessionProviderProfile(trx, acme, sessionId))).toMatchObject({
      id: profile.id,
      removed: true,
    });
  });

  it('gives the name free when the profile is removed, not while it is removing', async () => {
    const { id, name } = await addProfile();
    const again = () => inAcme((trx) => createProviderProfile(trx, acme, { kind: 'daytona', name, now }));
    await begin(id);
    expect(await again()).toEqual({ ok: false, error: 'name_taken' });
    await finish(id);
    expect(await again()).toMatchObject({ ok: true });
    expect(await again()).toEqual({ ok: false, error: 'name_taken' });
  });

  it('shows the reconciler a profile until it is removed', async () => {
    const { id } = await addProfile();
    const seen = async () => (await listProviderProfileRefs(db.app)).some((ref) => ref.id === id);
    await begin(id);
    expect(await seen()).toBe(true);
    await finish(id);
    expect(await seen()).toBe(false);
  });

  it('lists what is removing, with its error, its versions and when it was asked for', async () => {
    const profile = await addProfile([null, null]);
    const profileId = profile.id;
    await inAcme(async (trx) => {
      expect(await getRemovingProfile(trx, acme, profileId)).toBeUndefined();
      // Only for a profile that is removing.
      await setRemovalError(trx, acme, { profileId, error: 'x' });
      await beginProfileRemoval(trx, acme, { profileId, now });
      // Asking again does not start the wait again.
      await beginProfileRemoval(trx, acme, { profileId, now: later });
      const removing = {
        id: profileId,
        kind: 'daytona',
        name: profile.name,
        error: null,
        requestedAt: now,
        credentialsReplaced: false,
      };
      expect(await listRemovingProfiles(trx, acme)).toEqual([removing]);
      expect(await getRemovingProfile(trx, acme, profileId)).toMatchObject({
        requestedAt: now,
        versions: [{ version: 2 }, { version: 1 }],
      });

      await setRemovalError(trx, acme, { profileId, error: 'unreachable' });
      expect(await hasReplacedCredentials(trx, acme, profileId)).toBe(false);
      await appendAudit(trx, acme, {
        at: now,
        actorUserId: acme.userId,
        actorKind: 'user',
        action: 'provider_profile.rotate_credentials',
        targetType: 'provider_profile',
        // As the api writes it when the path has it in capitals.
        targetId: profileId.toUpperCase(),
        outcome: 'ok',
        detail: {},
      });
      expect(await hasReplacedCredentials(trx, acme, profileId)).toBe(true);
      expect(await hasReplacedCredentials(trx, acme, profileId.toUpperCase())).toBe(true);
      expect(await hasReplacedCredentials(trx, acme, acme.profileId)).toBe(false);
      expect(await listRemovingProfiles(trx, acme)).toEqual([
        { ...removing, error: 'unreachable', credentialsReplaced: true },
      ]);
      await setRemovalError(trx, acme, { profileId, error: null });
      expect(await listRemovingProfiles(trx, acme)).toMatchObject([{ error: null }]);

      await finishProfileRemoval(trx, acme, { profileId, now: later });
      expect(await listRemovingProfiles(trx, acme)).toEqual([]);
      expect(await getRemovingProfile(trx, acme, profileId)).toBeUndefined();
    });
  });

  it('names each credential once, and erases every version', async () => {
    const [one, two] = await inAcme(async (trx) => [await addSecret(trx), await addSecret(trx)] as const);
    const profile = await addProfile([one, two, one, null]);
    const secrets = await inAcme((trx) => eraseProviderProfile(trx, acme, profile.id));
    expect(secrets.sort()).toEqual([one, two].sort());
    const left = await db.owner
      .selectFrom('provider_profile_versions')
      .select('id')
      .where('profile_id', '=', profile.id)
      .execute();
    expect(left).toEqual([]);
    expect(await inAcme((trx) => getProviderRefs(trx, acme, [profile.id]))).toEqual(new Map());
    expect(await inAcme((trx) => lockProviderProfileForRemoval(trx, acme, profile.id))).toBe(false);

    const kept = await addProfile([one, one, two]);
    expect((await finish(kept.id)).sort()).toEqual([one, two].sort());
  });

  it('lets no other tenant see, remove or erase it', async () => {
    const { id, versionId } = await addProfile();
    await begin(id);
    // As itself, and with a filter that names the owner, where only the policies protect it.
    for (const scope of [globex, acme]) {
      await as(globex, async (trx) => {
        expect(await listRemovingProfiles(trx, scope)).toEqual([]);
        expect(await getRemovingProfile(trx, scope, id)).toBeUndefined();
        expect(await getProviderProfileVersion(trx, scope, versionId)).toBeUndefined();
        expect(await lockProviderProfileForRemoval(trx, scope, id)).toBe(false);
        expect(await shareProviderProfile(trx, scope, id)).toBe(false);
        expect(await getRemovalFacts(trx, scope, id)).toEqual(UNUSED);
        await setRemovalError(trx, scope, { profileId: id, error: 'x' });
        expect(await finishProfileRemoval(trx, scope, { profileId: id, now })).toEqual([]);
        expect(await eraseProviderProfile(trx, scope, id)).toEqual([]);
      });
    }
    expect(await inAcme((trx) => listRemovingProfiles(trx, acme))).toMatchObject([{ id, error: null }]);
    await finish(id);
  });

  it('counts the machines and turns that are in the way', async () => {
    const profile = await addProfile([null, null]);
    expect(await factsOf(profile.id)).toEqual(UNUSED);

    await inAcme((trx) => createSession(trx, acme, sessionInput(on(profile), now)));
    expect(await factsOf(profile.id)).toEqual({ ...UNUSED, referenced: true });

    // Its machine has another version than the current one.
    const [newest] = await inAcme((trx) => listProviderProfileVersions(trx, acme, profile.id));
    const tenant = { ...on(profile), profileVersionId: newest?.versionId ?? '' };
    const { turnId, machine } = await createTestSession(db.app, tenant, now);
    const used = { ...UNUSED, referenced: true, everHadMachine: true };
    expect(await factsOf(profile.id)).toEqual({ ...used, liveMachines: 1, openTurns: 1 });

    const setMachine = (status: 'paused' | 'failed' | 'destroyed') =>
      db.owner
        .updateTable('session_vms')
        .set({ status, destroyed_at: status === 'destroyed' ? now : null })
        .where('id', '=', machine.id)
        .execute();
    await setMachine('paused');
    expect(await factsOf(profile.id)).toMatchObject({ liveMachines: 1 });
    await setMachine('failed');
    expect(await factsOf(profile.id)).toMatchObject({ liveMachines: 0 });
    await setMachine('destroyed');
    for (const [status, openTurns] of [
      ['running', 1],
      ['completed', 0],
    ] as const) {
      await db.owner.updateTable('turns').set({ status }).where('id', '=', turnId).execute();
      expect(await factsOf(profile.id)).toEqual({ ...used, openTurns });
    }
  });

  it('counts webhooks, disabled ones too, and remembers a removed one', async () => {
    const { id } = await addProfile();
    const endpoints = [await addWebhook(id, 'b'), await addWebhook(id, 'a', false)];
    expect(await factsOf(id)).toEqual({ ...UNUSED, referenced: true, webhooks: ['a', 'b'] });
    for (const endpoint of endpoints) {
      await inAcme((trx) => updateWebhookEndpoint(trx, acme, endpoint.id, { removedAt: now }));
    }
    expect(await factsOf(id)).toEqual({ ...UNUSED, referenced: true });
  });

  it('counts the settings that name it, but not its hourly rate', async () => {
    const { id } = await addProfile();
    const set = (scope: 'organization' | 'project', key: SettingKey, value?: unknown) =>
      inAcme((trx) =>
        writeSettings(trx, acme, {
          scope,
          scopeId: scope === 'project' ? acme.projectId : acme.organizationId,
          changes: [{ key, before: null, after: value === undefined ? null : { value, locked: false } }],
          now,
        }),
      );
    await set('organization', 'usage.hourlyRateMicros', { [id]: 1 });
    await set('organization', 'provider.allowedProfileIds', [acme.profileId]);
    expect(await factsOf(id)).toEqual(UNUSED);

    await set('organization', 'provider.allowedProfileIds', [acme.profileId, id]);
    await set('project', 'provider.defaultProfileId', id);
    expect(await factsOf(id)).toEqual({
      ...UNUSED,
      settings: ['Provider profiles (organization)', 'Default provider profile (project Default project)'],
    });
    // An ID in a path may be in capitals.
    expect(await factsOf(id.toUpperCase())).toEqual(await factsOf(id));
    await set('organization', 'provider.allowedProfileIds');
    await set('project', 'provider.defaultProfileId', null);
    expect(await factsOf(id)).toEqual(UNUSED);
  });

  it('knows every table that refers to a profile', async () => {
    const { rows } = await sql<{ name: string }>`
      select distinct conrelid::regclass::text as name from pg_constraint
      where contype = 'f'
        and confrelid in ('provider_profiles'::regclass, 'provider_profile_versions'::regclass)`.execute(
      db.owner,
    );
    // A new one belongs in `referenced` of getRemovalFacts, or an erasure fails on it.
    expect(rows.map(({ name }) => name).sort()).toEqual([
      'provider_profile_versions',
      'session_vms',
      'sessions',
      'turn_model_usage',
      'usage_records',
      'webhook_endpoints',
    ]);
  });

  it('makes a user of the profile wait for a removal that began first', async () => {
    const { id } = await addProfile();
    const locked = deferred<boolean>();
    const release = deferred<undefined>();
    const removal = inAcme(async (trx) => {
      locked.resolve(await lockProviderProfileForRemoval(trx, acme, id));
      await release.promise;
      await beginProfileRemoval(trx, acme, { profileId: id, now });
    });
    expect(await locked.promise).toBe(true);
    const share = inAcme((trx) => shareProviderProfile(trx, acme, id));
    const wait = new Promise((resolve) => setTimeout(resolve, 200, 'waiting'));
    expect(await Promise.race([share, wait])).toBe('waiting');
    release.resolve(undefined);
    await removal;
    expect(await share).toBe(false);

    expect(await inAcme((trx) => shareProviderProfile(trx, acme, acme.profileId))).toBe(true);
    // Removing it without the cleanup needs the lock too.
    expect(await inAcme((trx) => lockProviderProfileForRemoval(trx, acme, id))).toBe(true);
    await finish(id);
    expect(await inAcme((trx) => lockProviderProfileForRemoval(trx, acme, id))).toBe(false);
  });

  it('does not bring the seeded profile back with the next seed', async () => {
    const seeded = () =>
      db.owner
        .selectFrom('provider_profiles')
        .select(['id', 'removed_at'])
        .where('organization_id', '=', globex.organizationId)
        .execute();
    const { profileId } = globex;
    await as(globex, (trx) => finishProfileRemoval(trx, globex, { profileId, now }));
    await seed(db.owner);
    expect(await seeded()).toEqual([{ id: profileId, removed_at: now }]);
    await as(globex, (trx) => eraseProviderProfile(trx, globex, profileId));
    await seed(db.owner);
    expect(await seeded()).toEqual([]);
  });
});
