// An installation has the migrations of the base branch, and rows, when it gets the new ones. Every other test
// starts from an empty database with all of them.
import { cp, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestDatabase, type TestDatabase } from '@yoke/testing';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate, readMigrations } from './migrate.ts';

const ALL = fileURLToPath(new URL('../migrations', import.meta.url));
/** The migrations of the base branch. CI gives their directory, see `integration` in scripts/ci/run.sh. */
const BASE = process.env['YOKE_BASE_MIGRATIONS'];

const ORGANIZATIONS = ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1'];

// Only columns that the first migrations made, so that it fits every state of the schema since. When a new
// column is required and has no default, this fails once it is merged: then an old api that still writes rows
// during an upgrade would fail too ("expand first", docs/development/conventions.md).
const rows = (id: string, name: string) => `
  INSERT INTO organizations (id, slug, name) VALUES ('${id}', '${name}', '${name}');
  INSERT INTO users (id, email, display_name) VALUES (gen_random_uuid(), '${name}@example.test', '${name}');
  INSERT INTO memberships (id, organization_id, user_id, role)
    SELECT gen_random_uuid(), '${id}', id, 'member' FROM users WHERE email = '${name}@example.test';
  INSERT INTO projects (id, organization_id, slug, name) VALUES (gen_random_uuid(), '${id}', 'default', 'Default');
  INSERT INTO provider_profiles (id, organization_id, kind, name) VALUES (gen_random_uuid(), '${id}', 'local', 'local');
  INSERT INTO provider_profile_versions (id, organization_id, profile_id, version, config, capabilities)
    SELECT gen_random_uuid(), '${id}', id, 1, '{}', '{}' FROM provider_profiles WHERE organization_id = '${id}';
  INSERT INTO sessions (id, organization_id, project_id, owner_user_id, provider_profile_id, harness, title,
      status, idle_timeout_seconds, max_lifetime_seconds, settings_sources, last_activity_at)
    SELECT gen_random_uuid(), '${id}', p.id, m.user_id, pp.id, 'fake', 'An old session', 'open', 900, 604800, '{}', now()
    FROM projects p JOIN memberships m USING (organization_id) JOIN provider_profiles pp USING (organization_id)
    WHERE p.organization_id = '${id}';
  INSERT INTO turns (id, organization_id, session_id, status, trigger)
    SELECT gen_random_uuid(), '${id}', id, 'completed', 'user' FROM sessions WHERE organization_id = '${id}';
  INSERT INTO messages (id, organization_id, session_id, seq, role, body)
    SELECT gen_random_uuid(), '${id}', id, 1, 'user', 'hello' FROM sessions WHERE organization_id = '${id}';
`;
const FILLED = `organizations users memberships projects provider_profiles provider_profile_versions
  sessions turns messages`.split(/\s+/);

/** All that migrations make, one line each. */
const SCHEMA = `
  WITH ours AS (SELECT oid, nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'),
    owned AS (SELECT classid, objid FROM pg_depend WHERE deptype = 'e')
  SELECT line FROM (
    SELECT format('relation %s.%s %s rls=%s,%s %s', nspname, relname, relkind, relrowsecurity, relforcerowsecurity,
        relacl) AS line
      FROM pg_class JOIN ours ON ours.oid = relnamespace
    UNION ALL
    SELECT format('column %s.%s %s %s notnull=%s default=%s %s', attrelid::regclass, attnum, attname,
        format_type(atttypid, atttypmod), attnotnull, pg_get_expr(adbin, adrelid), attacl)
      FROM pg_attribute JOIN pg_class ON pg_class.oid = attrelid JOIN ours ON ours.oid = relnamespace
      LEFT JOIN pg_attrdef ON adrelid = attrelid AND adnum = attnum
      WHERE attnum > 0 AND NOT attisdropped
    UNION ALL
    SELECT format('constraint %s %s %s', conrelid::regclass, conname, pg_get_constraintdef(pg_constraint.oid))
      FROM pg_constraint JOIN ours ON ours.oid = connamespace
    UNION ALL
    SELECT format('index %s', pg_get_indexdef(indexrelid))
      FROM pg_index JOIN pg_class ON pg_class.oid = indexrelid JOIN ours ON ours.oid = relnamespace
    UNION ALL
    SELECT format('policy %s %s %s %s %s using=%s check=%s', polrelid::regclass, polname, polcmd, polpermissive,
        polroles::regrole[], pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid))
      FROM pg_policy
    UNION ALL
    SELECT format('trigger %s', pg_get_triggerdef(oid)) FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL
    SELECT format('function %s %s', proacl, pg_get_functiondef(pg_proc.oid))
      FROM pg_proc JOIN ours ON ours.oid = pronamespace
      WHERE prokind IN ('f', 'p') AND ('pg_proc'::regclass, pg_proc.oid) NOT IN (SELECT classid, objid FROM owned)
    UNION ALL
    SELECT format('extension %s', extname) FROM pg_extension
    UNION ALL
    SELECT format('migration %s %s', version, checksum) FROM schema_migrations
  ) AS lines ORDER BY line COLLATE "C"`;

async function connected<T>(database: TestDatabase, use: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: database.connectionString });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}
const schemaOf = (database: TestDatabase) =>
  connected(database, async (client) =>
    (await client.query<{ line: string }>(SCHEMA)).rows.map(({ line }) => line),
  );
const rowsOf = (database: TestDatabase) =>
  connected(database, async (client) => {
    const counts: Record<string, number> = {};
    for (const table of FILLED) {
      const { rows } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      counts[table] = rows[0]?.n ?? 0;
    }
    return counts;
  });

let old: string;
let upgraded: TestDatabase;
let fresh: TestDatabase;
beforeAll(async () => {
  old = await mkdtemp(join(tmpdir(), 'migrations-'));
  const all = (await readMigrations(ALL)).map(({ version }) => `${version}.sql`);
  const base = BASE ? (await readdir(BASE)).filter((name) => name.endsWith('.sql')) : [];
  await mkdir(old, { recursive: true });
  // Without a new migration, or without a base to compare with, the newest one is the upgrade.
  if (BASE && base.length < all.length) await cp(BASE, old, { recursive: true });
  else for (const name of all.slice(0, -1)) await cp(join(ALL, name), join(old, name));
  [upgraded, fresh] = await Promise.all([createTestDatabase(), createTestDatabase()]);
});
afterAll(async () => {
  await Promise.all([upgraded.drop(), fresh.drop()]);
  await rm(old, { recursive: true, force: true });
});

it('brings a database with rows to the same schema as an empty one', async () => {
  const before = await migrate({ connectionString: upgraded.connectionString, directory: old });
  await connected(upgraded, async (client) => {
    for (const [index, id] of ORGANIZATIONS.entries()) await client.query(rows(id, `old-${String(index)}`));
  });
  const filled = await rowsOf(upgraded);

  const added = await migrate({ connectionString: upgraded.connectionString, directory: ALL });
  console.log(`upgraded from ${String(before.at(-1))} with ${added.join(', ')}`);
  expect(added.length).toBeGreaterThan(0);
  expect(await rowsOf(upgraded)).toEqual(filled);
  expect(filled).toMatchObject({ sessions: 2, messages: 2 });

  await migrate({ connectionString: fresh.connectionString, directory: ALL });
  const expected = await schemaOf(fresh);
  expect(expected.length).toBeGreaterThan(500);
  expect(await schemaOf(upgraded)).toEqual(expected);
  // The migrator finds every applied migration among the files, unchanged and in order.
  expect(await migrate({ connectionString: upgraded.connectionString, directory: ALL })).toEqual([]);
});
