import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestDatabase, type TestDatabase } from '@yoke/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db, pingDb } from './client.ts';
import { setLoginPassword } from './maintenance.ts';
import { migrate, readMigrations } from './migrate.ts';
import {
  createProject,
  createWebSession,
  findOrCreateUser,
  findWebSession,
  getMembershipRole,
  getProviderProfile,
  getProviderProfileVersion,
  listProviderProfiles,
  listUserOrganizations,
  revokeWebSession,
  setActiveOrganization,
} from './repositories/index.ts';
import { dexSubject, seed } from './seed.ts';
import { withTenant } from './tenancy.ts';
import { createMigratedDatabase, loadTenants, type MigratedDatabase } from './testing.ts';

const directory = fileURLToPath(new URL('../migrations', import.meta.url));

describe('migrations on an empty database', () => {
  let database: TestDatabase;
  let db: Db;

  beforeAll(async () => {
    database = await createTestDatabase();
    db = createDb({
      connectionString: database.connectionString,
      applicationName: 'yoke-test',
      onIdleError: () => undefined,
    });
  });
  afterAll(async () => {
    await db.destroy();
    await database.drop();
  });

  it('apply once each, even when two runners start together', async () => {
    const run = () => migrate({ connectionString: database.connectionString, directory });
    const results = await Promise.all([run(), run()]);

    const versions = (await readMigrations(directory)).map(({ version }) => version);
    expect(results.flat()).toEqual(versions);
    expect(await run()).toEqual([]);

    const rows = await db.selectFrom('schema_migrations').select('version').orderBy('version').execute();
    expect(rows.map(({ version }) => version)).toEqual(versions);
  });

  it('lets a role log in once it has a password', async () => {
    await pingDb(db);
    const role = `yoke_test_${randomBytes(4).toString('hex')}`;
    const password = "it's a test";
    await sql`create role ${sql.id(role)} nologin`.execute(db);
    try {
      await setLoginPassword(db, role, password);
      const url = new URL(database.connectionString);
      url.username = role;
      url.password = encodeURIComponent(password);
      const login = createDb({
        connectionString: url.href,
        applicationName: 'yoke-test',
        onIdleError: () => undefined,
      });
      await pingDb(login);
      await login.destroy();
    } finally {
      await sql`drop role ${sql.id(role)}`.execute(db);
    }
  });
});

describe('migration 0064', () => {
  it('gives invitations that exist two weeks from their creation', async () => {
    const database = await createTestDatabase();
    const { connectionString } = database;
    const before = await mkdtemp(join(tmpdir(), 'yoke-migrations-'));
    const db = createDb({ connectionString, applicationName: 'yoke-test', onIdleError: () => undefined });
    try {
      const older = (path: string) => !/\/\d{4}_[^/]*$/.test(path) || (path.split('/').at(-1) ?? '') < '0064';
      await cp(directory, before, { recursive: true, filter: older });
      await migrate({ connectionString, directory: before });
      await sql`
        with u as (insert into users (id, email, display_name) values (gen_random_uuid(), 'a@example.test', 'A') returning id),
          o as (insert into organizations (id, slug, name) values (gen_random_uuid(), 'old', 'Old') returning id)
        insert into invitations (id, organization_id, email, role, status, invited_by, created_at)
        select gen_random_uuid(), o.id, 'b@example.test', 'member', 'pending', u.id, '2026-01-01Z' from u, o`.execute(
        db,
      );
      expect((await migrate({ connectionString, directory }))[0]).toBe('0064_invitation_expiry');
      const stored = await db.selectFrom('invitations').select(['status', 'expires_at']).execute();
      expect(stored).toEqual([{ status: 'pending', expires_at: new Date('2026-01-15T00:00:00Z') }]);
    } finally {
      await db.destroy();
      await database.drop();
      await rm(before, { recursive: true, force: true });
    }
  });
});

describe('seed and identity', () => {
  const now = new Date();
  const issuer = 'http://127.0.0.1:5556/dex';
  let db: MigratedDatabase;

  beforeAll(async () => {
    db = await createMigratedDatabase();
  });
  afterAll(() => db.drop());

  const signIn = async (email: string, subject: string) => {
    const result = await findOrCreateUser(db.app, { issuer, subject, email, displayName: 'x' });
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
  const count = async () => {
    const counts: Record<string, number> = {};
    for (const table of [
      'users',
      'identities',
      'organizations',
      'memberships',
      'projects',
      'provider_profiles',
      'provider_profile_versions',
    ] as const) {
      const row = await db.owner
        .selectFrom(table)
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .executeTakeFirstOrThrow();
      counts[table] = row.n;
    }
    return counts;
  };

  it('seeds the same data however often it runs', async () => {
    await seed(db.owner);
    const first = await count();
    expect(first).toEqual({
      users: 4,
      identities: 4,
      organizations: 2,
      memberships: 5,
      projects: 2,
      provider_profiles: 2,
      provider_profile_versions: 2,
    });
    await seed(db.owner);
    expect(await count()).toEqual(first);
  });

  it('gives the local identity provider users their roles', async () => {
    const roles = async (email: string, userId: string) => {
      const user = await signIn(email, dexSubject(userId));
      const organizations = await listUserOrganizations(db.app, user.id);
      return organizations.map(({ slug, role }) => `${slug}:${role}`);
    };
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${String(n)}`;
    expect(await roles('admin@example.test', id(1))).toEqual(['acme:admin', 'globex:viewer']);
    expect(await roles('member@example.test', id(2))).toEqual(['acme:member']);
    expect(await roles('member2@example.test', id(4))).toEqual(['acme:member']);
    expect(await roles('viewer@example.test', id(3))).toEqual(['acme:viewer']);
    expect(await count()).toMatchObject({ users: 4 });
  });

  it('creates one user for concurrent first sign-ins, and never links by email', async () => {
    const users = await Promise.all([1, 2, 3].map(() => signIn('new@example.test', 'new')));
    expect(new Set(users.map(({ id }) => id)).size).toBe(1);
    expect(
      await findOrCreateUser(db.app, {
        issuer: 'https://other.example',
        subject: 's',
        email: 'NEW@example.test',
        displayName: 'x',
      }),
    ).toEqual({ ok: false, error: 'email_taken' });
  });

  it('finds a web session until it is revoked, expires, or the user is disabled', async () => {
    const { acme, globex } = await loadTenants(db.owner);
    const user = await signIn('member@example.test', dexSubject('00000000-0000-4000-8000-000000000002'));
    const expiresAt = new Date(now.getTime() + 60_000);
    const create = () => createWebSession(db.app, { userId: user.id, activeOrganizationId: null, expiresAt });
    const { id, token } = await create();
    expect(await findWebSession(db.app, { token, now })).toEqual({
      id,
      user,
      activeOrganizationId: null,
      expiresAt,
    });
    expect(await findWebSession(db.app, { token, now: expiresAt })).toBeUndefined();
    expect(await findWebSession(db.app, { token: `${token}x`, now })).toBeUndefined();

    const activate = (organizationId: string) =>
      setActiveOrganization(db.app, { webSessionId: id, organizationId });
    expect(await activate(globex.organizationId)).toBe(false);
    expect(await activate(acme.organizationId)).toBe(true);
    expect(await findWebSession(db.app, { token, now })).toMatchObject({
      activeOrganizationId: acme.organizationId,
    });

    await revokeWebSession(db.app, { webSessionId: id, now });
    expect(await findWebSession(db.app, { token, now })).toBeUndefined();

    const other = await create();
    const key = { userId: user.id, organizationId: acme.organizationId };
    expect(await getMembershipRole(db.app, key)).toBe('member');
    expect(
      await getMembershipRole(db.app, { ...key, organizationId: globex.organizationId }),
    ).toBeUndefined();
    await db.owner.updateTable('users').set({ disabled_at: now }).where('id', '=', user.id).execute();
    expect(await findWebSession(db.app, { token: other.token, now })).toBeUndefined();
    expect(await getMembershipRole(db.app, key)).toBeUndefined();
  });

  it('reads projects and provider profiles', async () => {
    const { acme } = await loadTenants(db.owner);
    await withTenant(db.app, acme, async (trx) => {
      expect(await createProject(trx, acme, { slug: 'web', name: 'Web' })).toMatchObject({ ok: true });
      expect(await createProject(trx, acme, { slug: 'web', name: 'Web' })).toEqual({
        ok: false,
        error: 'slug_taken',
      });
      const profile = await getProviderProfile(trx, acme, acme.profileId);
      expect(profile).toMatchObject({ kind: 'local', name: 'local', disabled: false, version: 1 });
      expect(await getProviderProfileVersion(trx, acme, acme.profileVersionId)).toEqual(profile);
      expect(await listProviderProfiles(trx, acme)).toEqual([profile]);
    });
  });
});
