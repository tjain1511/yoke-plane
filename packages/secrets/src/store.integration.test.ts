import { type TenantScope, type Trx, withTenant } from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { systemClock } from '@yoke/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { rewrapAll } from './rewrap.ts';
import { createSecretStore, type SecretStore } from './store.ts';
import { testKey, testKeyring } from './testing.ts';

const VALUE = 'synthetic-secret-value-91c4';
const NEXT = 'synthetic-secret-value-next';
const use = { purpose: 'test', context: { profileId: 'p1' } };
const [k1, k2] = [testKey('k1'), testKey('k2')];

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
let store: SecretStore;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
  store = createSecretStore({ keyring: testKeyring(k1), clock: systemClock });
});
beforeEach(() => resetSessions(db.owner));
afterAll(() => db.drop());

const inside = <T>(tenant: TenantScope, work: (trx: Trx) => Promise<T>) => withTenant(db.app, tenant, work);
const put = (tenant: TenantScope = acme, value = VALUE) =>
  inside(tenant, (trx) => store.put(trx, tenant, { kind: 'provider.credentials', name: 'Key', value }));
const resolve = (ref: string, tenant: TenantScope = acme, from = store) =>
  inside(tenant, (trx) => from.resolve(trx, tenant, ref, use));
const row = (id: string) =>
  db.owner.selectFrom('secrets').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

describe('secret store', () => {
  it('returns the value, describes it without, and audits the use', async () => {
    const ref = await put();
    const before = await inside(acme, (trx) => store.describe(trx, acme, ref));
    expect(before).toMatchObject({
      kind: 'provider.credentials',
      name: 'Key',
      version: 1,
      ownerUserId: null,
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(before?.fingerprint).toMatch(/^[0-9a-f]{8}$/);
    expect(await resolve(ref)).toBe(VALUE);
    const after = await inside(acme, (trx) => store.describe(trx, acme, ref));
    expect(after?.lastUsedAt).toBeInstanceOf(Date);

    const audit = await db.owner.selectFrom('audit_log').selectAll().execute();
    expect(audit).toMatchObject([
      {
        action: 'secret.resolve',
        target_id: ref,
        actor_kind: 'system',
        outcome: 'ok',
        detail: { purpose: 'test', profileId: 'p1', version: 1 },
      },
    ]);
    const stored = await row(ref);
    expect(stored.ciphertext.includes(VALUE)).toBe(false);
    expect(JSON.stringify([before, after, audit])).not.toContain(VALUE);
  });

  it('replaces the value on rotation', async () => {
    const ref = await put();
    const [first, before] = [await inside(acme, (trx) => store.describe(trx, acme, ref)), await row(ref)];
    const rotated = await inside(acme, (trx) => store.rotate(trx, acme, ref, NEXT));
    expect(rotated.version).toBe(2);
    expect(rotated.rotatedAt).toBeInstanceOf(Date);
    expect(rotated.fingerprint).not.toBe(first?.fingerprint);
    expect(await resolve(ref)).toBe(NEXT);
    // Putting the old value back does not bring it to life: it was sealed for version 1.
    const { ciphertext, nonce, wrapped_key } = before;
    await db.owner
      .updateTable('secrets')
      .set({ ciphertext, nonce, wrapped_key })
      .where('id', '=', ref)
      .execute();
    await expect(resolve(ref)).rejects.toThrow('cannot be read');
  });

  it('counts concurrent rotations', async () => {
    const ref = await put();
    await Promise.all([1, 2, 3].map(() => inside(acme, (trx) => store.rotate(trx, acme, ref, NEXT))));
    expect((await row(ref)).version).toBe(4);
    expect(await resolve(ref)).toBe(NEXT);
  });

  it('forgets a revoked value, and audits the refusal when the caller goes on', async () => {
    const ref = await put();
    await inside(acme, (trx) => store.revoke(trx, acme, ref));
    await inside(acme, (trx) => store.revoke(trx, acme, ref));
    expect((await row(ref)).ciphertext).toHaveLength(0);
    await inside(acme, async (trx) => {
      await expect(store.resolve(trx, acme, ref, use)).rejects.toThrow('was revoked');
    });
    await expect(inside(acme, (trx) => store.rotate(trx, acme, ref, NEXT))).rejects.toThrow('was revoked');
    const audit = await db.owner.selectFrom('audit_log').select(['outcome', 'detail']).execute();
    expect(audit).toEqual([
      { outcome: 'failed', detail: { purpose: 'test', profileId: 'p1', reason: 'missing' } },
    ]);
  });

  it('gives another organization nothing', async () => {
    const ref = await put();
    await expect(resolve(ref, globex)).rejects.toThrow('does not exist');
    expect(await inside(globex, (trx) => store.describe(trx, globex, ref))).toBeUndefined();
    await expect(inside(globex, (trx) => store.rotate(trx, globex, ref, NEXT))).rejects.toThrow();
    await inside(globex, (trx) => store.revoke(trx, globex, ref));
    // Also when the code names the right organization in the wrong transaction.
    await expect(inside(globex, (trx) => store.resolve(trx, acme, ref, use))).rejects.toThrow();
    expect(await resolve(ref)).toBe(VALUE);
  });

  it('does not open a value that was moved to another tenant or record', async () => {
    const [source, theirs, other] = [await put(), await put(globex, 'theirs'), await put(acme, 'other')];
    const { ciphertext, nonce, wrapped_key } = await row(source);
    for (const [target, tenant] of [
      [theirs, globex],
      [other, acme],
    ] as const) {
      await db.owner
        .updateTable('secrets')
        .set({ ciphertext, nonce, wrapped_key })
        .where('id', '=', target)
        .execute();
      await expect(resolve(target, tenant)).rejects.toThrow('cannot be read');
    }
  });

  it('shows the app role no sealed value', async () => {
    const ref = await put();
    for (const column of ['ciphertext', 'nonce'] as const) {
      await expect(
        inside(acme, (trx) => trx.selectFrom('secrets').select(column).where('id', '=', ref).execute()),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('moves every tenant to a new key, after which the old key is not needed', async () => {
    await db.owner.deleteFrom('secrets').execute();
    const refs = [await put(), await put(acme, NEXT), await put(globex, 'theirs')];
    const [first = '', second = '', third = ''] = refs;
    const revoked = await put();
    await inside(acme, (trx) => store.revoke(trx, acme, revoked));
    const untouched = await row(first);

    const onlyNew = createSecretStore({ keyring: testKeyring(k2), clock: systemClock });
    expect(await rewrapAll(db.app, onlyNew)).toEqual({ rewrapped: 0, unreadable: 3 });
    await expect(resolve(first, acme, onlyNew)).rejects.toThrow('cannot be read');

    const both = createSecretStore({ keyring: testKeyring(k2, k1), clock: systemClock });
    expect(await resolve(first, acme, both)).toBe(VALUE);
    expect(await rewrapAll(db.app, both)).toEqual({ rewrapped: 3, unreadable: 0 });
    expect(await rewrapAll(db.app, both)).toEqual({ rewrapped: 0, unreadable: 0 });

    expect(await resolve(first, acme, onlyNew)).toBe(VALUE);
    expect(await resolve(second, acme, onlyNew)).toBe(NEXT);
    expect(await resolve(third, globex, onlyNew)).toBe('theirs');
    const moved = await row(first);
    expect(moved).toMatchObject({ key_id: 'k2', version: 1, rotated_at: null });
    expect(moved.ciphertext.equals(untouched.ciphertext)).toBe(true);
  });
});
