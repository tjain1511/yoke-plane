import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getSession, listProjects, listSessions } from './repositories/index.ts';
import type { Trx } from './tenancy.ts';
import { withTenant } from './tenancy.ts';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  populateTenant,
  type TestTenant,
} from './testing.ts';
import { newId } from './values.ts';

const now = new Date();

describe('tenant isolation', () => {
  let db: MigratedDatabase;
  let acme: TestTenant;
  let globex: TestTenant;
  let globexSession: string;
  let tables: { name: string; column: string; partition: boolean }[];

  beforeAll(async () => {
    db = await createMigratedDatabase();
    ({ acme, globex } = await loadTenants(db.owner));
    await populateTenant(db.app, acme, now);
    globexSession = await populateTenant(db.app, globex, now);
    const { rows } = await sql<(typeof tables)[number]>`
      select c.relname as name, a.attname as column, c.relispartition as partition
      from pg_class c join pg_attribute a on a.attrelid = c.oid
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
        and (a.attname = 'organization_id' or (c.relname = 'organizations' and a.attname = 'id'))
      order by c.relname`.execute(db.owner);
    tables = rows;
  });
  afterAll(() => db.drop());

  /** Runs as yoke_app with full rights on the table, so that only its policies can protect it. */
  const asApp = async <T>(table: string, organizationId: string | null, fn: (trx: Trx) => Promise<T>) => {
    const trx = await db.owner.startTransaction().execute();
    try {
      await sql`grant select, insert, update, delete on ${sql.table(table)} to yoke_app`.execute(trx);
      await sql`set local role yoke_app`.execute(trx);
      if (organizationId !== null) {
        await sql`select set_config('app.organization_id', ${organizationId}, true)`.execute(trx);
      }
      return await fn(trx);
    } finally {
      await trx.rollback().execute();
    }
  };
  const organizationsIn = async (trx: Db, table: string, column: string): Promise<string[]> => {
    const { rows } = await sql<{ id: string }>`
      select distinct ${sql.ref(column)} as id from ${sql.table(table)}`.execute(trx);
    return rows.map(({ id }) => id).sort();
  };
  type Db = MigratedDatabase['owner'];

  it('finds the tenant tables', () => {
    expect(tables.filter(({ partition }) => !partition).length).toBeGreaterThanOrEqual(17);
    expect(tables.some(({ partition }) => partition)).toBe(true);
  });

  it('enables and forces a tenant policy on every one', async () => {
    const { rows } = await sql<{ name: string; enabled: boolean; forced: boolean; policy: string | null }>`
      select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
        (select concat_ws(' / ', p.cmd, p.roles::text, p.qual, p.with_check) from pg_policies p
         where p.tablename = c.relname and p.policyname = 'tenant_isolation') as policy
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')`.execute(
      db.owner,
    );
    const actual = new Map(rows.map((row) => [row.name, row]));
    for (const { name, column } of tables) {
      const rule = `(${column} = current_organization_id())`;
      expect(actual.get(name)).toEqual({
        name,
        enabled: true,
        forced: true,
        policy: `ALL / {public} / ${rule} / ${rule}`,
      });
    }
  });

  it('has no other policy that applies to the app role', async () => {
    const { rows } = await sql`
      select tablename, policyname from pg_policies
      where policyname <> 'tenant_isolation' and roles <> '{yoke_system}'`.execute(db.owner);
    expect(rows).toEqual([]);
  });

  it('shows each tenant only its own rows, in every table', async () => {
    const both = [acme.organizationId, globex.organizationId].sort();
    for (const { name, column, partition } of tables) {
      if (partition) continue;
      expect(await organizationsIn(db.owner, name, column), `populateTenant() must fill ${name}`).toEqual(
        both,
      );
      for (const id of both) {
        const seen = await asApp(name, id, (trx) => organizationsIn(trx, name, column));
        expect(seen, name).toEqual([id]);
      }
    }
  });

  it('shows nothing without a tenant, in every table and partition', async () => {
    for (const { name, column } of tables) {
      expect(await asApp(name, null, (trx) => organizationsIn(trx, name, column)), name).toEqual([]);
      // What the setting reads as on a connection that had a tenant before.
      expect(await asApp(name, '', (trx) => organizationsIn(trx, name, column)), name).toEqual([]);
    }
  });

  it("rejects a row with the other tenant's ID, in every table", async () => {
    for (const { name, column, partition } of tables) {
      if (partition) continue;
      const insert = asApp(name, acme.organizationId, (trx) =>
        sql`
          insert into ${sql.table(name)}
          select (jsonb_populate_record(row, jsonb_build_object(${column}::text, ${globex.organizationId}::text))).*
          from ${sql.table(name)} row limit 1`.execute(trx),
      );
      await expect(insert, name).rejects.toThrow(/violates row-level security policy/);
    }
  });

  it('holds on pooled connections of the real app role', async () => {
    await withTenant(db.app, acme, async (trx) => {
      const { rows } = await sql`select current_user::text as role`.execute(trx);
      expect(rows).toEqual([{ role: 'yoke_app' }]);
      expect(await getSession(trx, acme, globexSession)).toBeUndefined();
      // Even when the filter names the other tenant.
      expect(await getSession(trx, globex, globexSession)).toBeUndefined();
      expect(await listProjects(trx, acme)).toHaveLength(1);
      expect((await listSessions(trx, acme, { owner: 'all', limit: 10 })).items).toHaveLength(1);
    });
    expect(await db.app.selectFrom('sessions').select('id').execute()).toEqual([]);
    expect(await db.app.selectFrom('organizations').select('id').execute()).toEqual([]);
  });

  it('makes a reference into another tenant impossible', async () => {
    const insert = withTenant(db.app, acme, (trx) =>
      trx
        .insertInto('messages')
        .values({
          id: newId(),
          organization_id: acme.organizationId,
          session_id: globexSession,
          seq: 99,
          role: 'user',
          body: 'x',
        })
        .execute(),
    );
    await expect(insert).rejects.toThrow(/foreign key/);
  });

  it('opens a sealed secret for its own tenant only', async () => {
    const { id } = await db.owner
      .selectFrom('secrets')
      .select('id')
      .where('organization_id', '=', globex.organizationId)
      .executeTakeFirstOrThrow();
    const open = (tenant: TestTenant) =>
      withTenant(db.app, tenant, async (trx) => {
        const { rows } = await sql`select version from open_secret(${id}, ${now})`.execute(trx);
        return rows;
      });
    expect(await open(acme)).toEqual([]);
    expect(await open(globex)).toEqual([{ version: 1 }]);
    const { rows } = await sql`select version from open_secret(${id}, ${now})`.execute(db.app);
    expect(rows).toEqual([]);
  });

  it('keeps secret values and direct partition access from the app role', async () => {
    await expect(
      withTenant(db.app, acme, (trx) => trx.selectFrom('secrets').selectAll().execute()),
    ).rejects.toThrow(/permission denied/);
    const partition = tables.find((table) => table.partition)?.name ?? '';
    await expect(
      withTenant(db.app, acme, (trx) => sql`select from ${sql.table(partition)}`.execute(trx)),
    ).rejects.toThrow(/permission denied/);
  });
});
