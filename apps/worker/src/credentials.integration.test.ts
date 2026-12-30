import { computeAdapters } from '@yoke/compute-adapters';
import { API_KEY, FakeDaytona } from '@yoke/compute-adapters/testing/daytona';
import {
  addProviderProfileVersion,
  createProviderProfile,
  enableProviderProfile,
  getProviderProfile,
  type JsonObject,
  type ProviderProfile,
  recordProfileCheck,
} from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { putProviderCredentials } from '@yoke/secrets';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { computeForProfile } from './controller/compute.ts';
import { Reconciler } from './controller/reconciler.ts';
import { Harness } from './test-support.ts';

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
});
afterAll(() => db.drop());
beforeEach(async () => {
  await resetSessions(db.owner);
});

let names = 0;
/** A Daytona profile whose key is in the secret store. */
async function profileWith(h: Harness, apiKey: string, config: JsonObject = {}, validated = true) {
  const { tenant, secrets, clock } = h;
  const now = clock.now();
  return h.in(async (trx): Promise<ProviderProfile> => {
    const name = `Daytona ${String(++names)}`;
    const created = await createProviderProfile(trx, tenant, { kind: 'daytona', name, now });
    if (!created.ok) throw new Error(created.error);
    const { id: profileId } = created.value;
    const credentialSecretId = await putProviderCredentials(secrets, trx, tenant, {
      name,
      values: { apiKey },
    });
    await addProviderProfileVersion(trx, tenant, { profileId, config, credentialSecretId, now });
    const profile = await getProviderProfile(trx, tenant, profileId);
    if (!profile) throw new Error('no profile');
    if (!validated) return profile;
    await recordProfileCheck(trx, tenant, { versionId: profile.versionId, problems: [], now });
    await enableProviderProfile(trx, tenant, { profileId, version: 1 });
    return { ...profile, disabled: false, validatedAt: now };
  });
}
/** Uses the profile for one session, as the api would have recorded it. */
const sessionOn = async (h: Harness, profile: ProviderProfile): Promise<string> => {
  const { sessionId } = await h.session();
  await db.owner
    .updateTable('sessions')
    .set({ provider_profile_id: profile.id, provider_profile_version_id: profile.versionId })
    .where('id', '=', sessionId)
    .execute();
  return sessionId;
};

it('runs the Daytona adapter with a stored key and nothing in the environment', async () => {
  const daytona = await FakeDaytona.start();
  try {
    const h = new Harness(db.app, acme);
    const adapterFor = computeAdapters({
      daytona: { platformId: 'test' },
      machineAddresses: { YOKE_CONTROL_PLANE_URL: 'https://yoke.example.com' },
    });
    const deps = { ...h.deps, adapterFor };
    const use = async (apiKey: string) => {
      const profile = await profileWith(h, apiKey, { baseUrl: daytona.url });
      const { adapter, ctx } = await computeForProfile(deps, acme, profile);
      return adapter.validateProfile(ctx);
    };
    expect(await use(API_KEY)).toEqual({ ok: true });
    expect(await use('synthetic-wrong-key')).toMatchObject({ ok: false });
  } finally {
    await daytona.close();
  }
});

it('gives the provider the current key for every operation, and audits each use', async () => {
  const h = new Harness(db.app, acme);
  const profile = await profileWith(h, 'synthetic-key-one');
  const sessionId = await sessionOn(h, profile);
  await h.drain();
  expect((await h.machine(sessionId)).status).toBe('booting');
  expect(h.adapter.lastContext).toMatchObject({
    profile: { id: profile.id, kind: 'daytona' },
    credentials: { apiKey: 'synthetic-key-one' },
  });

  const secretId = profile.credentialSecretId ?? '';
  await h.in((trx) => h.secrets.rotate(trx, acme, secretId, '{"apiKey":"synthetic-key-two"}'));
  h.clock.advance(60);
  await new Reconciler(h.deps).tick();
  expect(h.adapter.lastContext?.credentials).toEqual({ apiKey: 'synthetic-key-two' });

  // The reconciler also asked for the profiles of the other tests.
  const uses = (await h.audit('secret.resolve')).filter(({ profileId }) => profileId === profile.id);
  expect(new Set(uses.map(({ purpose }) => purpose))).toEqual(new Set(['provider.use', 'reconcile']));
  for (const detail of uses) expect(detail).toMatchObject({ profileVersion: '1' });
  expect(JSON.stringify(uses)).not.toContain('synthetic-key');
});

it('audits the reconciler once an hour for each version of a key, and every other use', async () => {
  const h = new Harness(db.app, acme);
  const profile = await profileWith(h, 'synthetic-key-one');
  const secretId = profile.credentialSecretId ?? '';
  const reconciler = new Reconciler(h.deps);
  const audited = async (purpose: string) =>
    (await h.audit('secret.resolve')).filter(
      ({ profileId, purpose: found }) => profileId === profile.id && found === purpose,
    );
  const lastUse = async () => (await h.in((trx) => h.secrets.describe(trx, acme, secretId)))?.lastUsedAt;
  const pass = async (count: number) => {
    for (let i = 0; i < count; i++) {
      h.clock.advance(60);
      await reconciler.tick();
    }
  };

  await pass(1);
  const first = await lastUse();
  await pass(4);
  // Still from memory.
  expect(await lastUse()).toEqual(first);
  await pass(5);
  expect(await lastUse()).not.toEqual(first);
  expect(await audited('reconcile')).toHaveLength(1);

  await computeForProfile(h.deps, acme, profile);
  await computeForProfile(h.deps, acme, profile);
  expect(await audited('provider.use')).toHaveLength(2);

  // A new key is used, and audited, at once.
  await h.in((trx) => h.secrets.rotate(trx, acme, secretId, '{"apiKey":"synthetic-key-two"}'));
  const { credentials } = h.deps;
  expect(await credentials.resolve(acme, profile, 'reconcile')).toEqual({ apiKey: 'synthetic-key-two' });
  await pass(5);
  expect(await audited('reconcile')).toHaveLength(2);
  await pass(60);
  expect(await audited('reconcile')).toHaveLength(3);

  // So is a revocation, whose refusals do not flood the log either.
  await h.in((trx) => h.secrets.revoke(trx, acme, secretId));
  await expect(credentials.resolve(acme, profile, 'reconcile')).rejects.toThrow('was revoked');
  await pass(3);
  expect(await audited('reconcile')).toHaveLength(4);
});

it('launches every machine with the version the session was created with', async () => {
  const h = new Harness(db.app, acme);
  const first = await profileWith(h, 'synthetic-key', { region: 'us' });
  const sessionId = await sessionOn(h, first);
  await h.in(async (trx) => {
    const now = h.clock.now();
    const next = { profileId: first.id, config: { region: 'eu' }, now };
    const { credentialSecretId } = first;
    const version = await addProviderProfileVersion(trx, acme, { ...next, credentialSecretId });
    await enableProviderProfile(trx, acme, { profileId: first.id, version });
  });
  await h.drain();
  expect((await h.machine(sessionId)).profileVersionId).toBe(first.versionId);
  expect(h.adapter.lastContext?.profile.config).toEqual({ region: 'us' });
});

it('refuses a revoked key and keeps the refusal in the audit log', async () => {
  const h = new Harness(db.app, acme);
  const profile = await profileWith(h, 'synthetic-key');
  await h.in((trx) => h.secrets.revoke(trx, acme, profile.credentialSecretId ?? ''));
  await expect(computeForProfile(h.deps, acme, profile)).rejects.toThrow('was revoked');
  expect(await h.audit('secret.resolve')).toEqual([expect.objectContaining({ reason: 'missing' })]);
  // Another organization cannot use it either.
  await expect(computeForProfile(h.deps, globex, profile)).rejects.toThrow('does not exist');
});

it('does not ask a provider about a profile that was never validated', async () => {
  const h = new Harness(db.app, acme);
  const draft = await profileWith(h, 'synthetic-key', {}, false);
  await new Reconciler(h.deps).tick();
  const uses = await h.audit('secret.resolve');
  expect(uses.filter(({ profileId }) => profileId === draft.id)).toEqual([]);
});
