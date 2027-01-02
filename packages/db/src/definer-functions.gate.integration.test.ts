import { type RawBuilder, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedDatabase, loadTenants, type MigratedDatabase, populateTenant } from './testing.ts';
import type { TestTenant } from './testing.ts';
import type { Trx } from './tenancy.ts';
import { hashToken } from './tokens.ts';
import { newId } from './values.ts';

// Rollout gate 1, in the database: a `security definer` function passes by row-level security, so each
// one may return and change only what its comment in the migration says.

type Row = Record<string, unknown>;
interface World {
  trx: Trx;
  acme: TestTenant;
  globex: TestTenant;
  now: Date;
  later: Date;
  /** Runs a statement as the owner, who sees and may change everything. */
  owner: (statement: RawBuilder<unknown>) => Promise<Row[]>;
  /** Runs a query as the services do: as yoke_app, and without a tenant unless one is named. */
  app: (statement: RawBuilder<unknown>, tenant?: TestTenant) => Promise<Row[]>;
}

const MACHINE = [
  'generation',
  'id',
  'idle_deadline_at',
  'lifetime_deadline_at',
  'machine_key',
  'organization_id',
  'profile_version_id',
  'session_id',
  'status',
  'status_changed_at',
];
const JOB = [
  'attempts',
  'created_at',
  'finished_at',
  'id',
  'key',
  'kind',
  'last_error',
  'leased_by',
  'leased_until',
  'organization_id',
  'payload',
  'run_at',
];
const columns = (rows: Row[]) => Object.keys(rows[0] ?? {}).sort();
const organizations = (rows: Row[]) => [...new Set(rows.map((row) => row['organization_id']))].sort();
const bothOf = ({ acme, globex }: World) => [acme.organizationId, globex.organizationId].sort();
const table = (world: World, name: string) =>
  world.owner(sql`select * from ${sql.table(name)} order by 1, 2`);

/** Leases one job of acme and one of globex to worker `w`, and returns acme's. */
async function leased(world: World): Promise<string> {
  const { now, later } = world;
  await world.owner(sql`delete from jobs`);
  for (const { organizationId } of [world.acme, world.globex]) {
    await world.owner(sql`
      insert into jobs (id, organization_id, kind, key, payload, run_at, attempts, leased_by, leased_until)
      values (${newId()}, ${organizationId}, 'probe', 'k', '{}', ${now}, 1, 'w', ${later})`);
  }
  const [job] = await world.owner(
    sql`select id from jobs where organization_id = ${world.acme.organizationId}`,
  );
  return String(job?.['id']);
}
/** A function that acts for the holder of a lease must act for nobody else, and on no other job. */
const onlyForHolder =
  (call: (id: string, worker: string, attempt: number, world: World) => RawBuilder<unknown>) =>
  async (world: World): Promise<void> => {
    const id = await leased(world);
    const before = await table(world, 'jobs');
    expect(await world.app(call(id, 'other', 1, world))).toEqual([{ held: false }]);
    expect(await world.app(call(id, 'w', 2, world))).toEqual([{ held: false }]);
    expect(await table(world, 'jobs')).toEqual(before);
    expect(await world.app(call(id, 'w', 1, world))).toEqual([{ held: true }]);
    const after = await table(world, 'jobs');
    expect(after.filter((row) => row['id'] !== id)).toEqual(before.filter((row) => row['id'] !== id));
    expect(after).not.toEqual(before);
  };
/** A function that finds a row by a token's hash. */
const byToken =
  (tokens: string, call: (hash: string, world: World) => RawBuilder<unknown>, names: string[]) =>
  async (world: World): Promise<void> => {
    const { organizationId } = world.acme;
    await world.owner(sql`
      update ${sql.table(tokens)} set token_hash = ${hashToken('secret')}, expires_at = ${world.later}
      where organization_id = ${organizationId}`);
    expect(await world.app(call(hashToken('guess'), world))).toEqual([]);
    // The hash is what is stored. Whoever reads the table must not be able to use it as the token.
    expect(await world.app(call('secret', world))).toEqual([]);
    const found = await world.app(call(hashToken('secret'), world));
    expect(found).toHaveLength(1);
    expect(organizations(found)).toEqual([organizationId]);
    expect(columns(found)).toEqual(names);
  };

const withMachines = (status: string) => (world: World) =>
  world.owner(sql`
    update session_vms set status = ${status}, status_changed_at = ${world.now}, working = false,
      idle_deadline_at = ${world.now}, lifetime_deadline_at = ${world.now},
      destroyed_at = ${status === 'destroyed' ? world.now : null}`);
/** The machines of every organization that are due, and what the loops need to know of them. */
const dueMachines =
  (due: string, notDue: string, call: (world: World) => RawBuilder<unknown>) =>
  async (world: World): Promise<void> => {
    await withMachines(notDue)(world);
    expect(await world.app(call(world))).toEqual([]);
    await withMachines(due)(world);
    const rows = await world.app(call(world));
    expect(organizations(rows)).toEqual(bothOf(world));
    expect(columns(rows)).toEqual(MACHINE);
  };

/** One entry per function. A new one has to be added here. */
const CASES: Record<string, (world: World) => Promise<void>> = {
  'user_organizations(p_user_id uuid)': async (world) => {
    const id = newId();
    await world.owner(
      sql`insert into users (id, email, display_name) values (${id}, 'one@example.test', 'o')`,
    );
    expect(await world.app(sql`select * from user_organizations(${id})`)).toEqual([]);
    await world.owner(sql`
      insert into memberships (id, organization_id, user_id, role)
      values (${newId()}, ${world.globex.organizationId}, ${id}, 'member')`);
    const mine = await world.app(sql`select * from user_organizations(${id})`);
    expect(mine).toEqual([
      { id: world.globex.organizationId, slug: 'globex', name: 'Globex', role: 'member' },
    ]);
    await world.owner(sql`update users set disabled_at = now() where id = ${id}`);
    expect(await world.app(sql`select * from user_organizations(${id})`)).toEqual([]);
  },
  'organization_refs(p_after uuid, p_limit integer)': async (world) => {
    const rows = await world.app(sql`select * from organization_refs(null, 10)`);
    expect(rows.map(({ id }) => id)).toEqual(bothOf(world));
    expect(columns(rows)).toEqual(['id']);
  },
  'sessions_deleting(p_after uuid, p_limit integer)': async (world) => {
    const list = (after: string | null) =>
      world.app(sql`select * from sessions_deleting(${after}::uuid, 10)`);
    expect(await list(null)).toEqual([]);
    await world.owner(sql`update sessions set status = 'deleting', deletion_requested_at = ${world.now}`);
    const rows = await list(null);
    expect(organizations(rows)).toEqual(bothOf(world));
    expect(columns(rows)).toEqual(['id', 'organization_id']);
    expect(await list(String(rows.at(-1)?.['id']))).toEqual([]);
  },
  'accept_invitations(p_user_id uuid, p_email citext, p_now timestamp with time zone)': async (world) => {
    const id = newId();
    await world.owner(
      sql`insert into users (id, email, display_name) values (${id}, 'one@example.test', 'o')`,
    );
    // The fixture invited another address to both.
    await world.owner(sql`
      update invitations set email = 'one@example.test'
      where organization_id = ${world.globex.organizationId}`);
    const accepted = await world.app(
      sql`select * from accept_invitations(${id}, 'one@example.test', ${world.now})`,
    );
    expect(organizations(accepted)).toEqual([world.globex.organizationId]);
    const members = await world.owner(sql`select organization_id from memberships where user_id = ${id}`);
    expect(members).toEqual([{ organization_id: world.globex.organizationId }]);
    const pending = await world.owner(sql`select organization_id from invitations where status = 'pending'`);
    expect(pending).toEqual([{ organization_id: world.acme.organizationId }]);
  },

  'consume_runtime_token(p_token_hash text, p_now timestamp with time zone)': async (world) => {
    const names = ['generation', 'machine_id', 'organization_id', 'session_id', 'token_id'];
    const others = () =>
      world.owner(sql`select * from runtime_tokens where organization_id = ${world.globex.organizationId}`);
    const before = await others();
    await byToken(
      'runtime_tokens',
      (hash, { now }) => sql`select * from consume_runtime_token(${hash}, ${now})`,
      names,
    )(world);
    expect(await others()).toEqual(before);
    await withMachines('destroying')(world);
    const gone = sql`select * from consume_runtime_token(${hashToken('secret')}, ${world.now})`;
    expect(await world.app(gone)).toEqual([]);
  },
  'describe_runtime_token(p_token_hash text)': byToken(
    'runtime_tokens',
    (hash) => sql`select * from describe_runtime_token(${hash})`,
    ['generation', 'machine_id', 'machine_status', 'organization_id', 'session_id'],
  ),
  'find_gateway_token(p_token_hash text, p_now timestamp with time zone)': async (world) => {
    const find = (hash: string, at = world.now) => sql`select * from find_gateway_token(${hash}, ${at})`;
    const names = ['generation', 'machine_id', 'organization_id', 'session_id', 'turn_id'];
    await byToken('gateway_tokens', (hash) => find(hash), names)(world);
    const tooLate = new Date(world.later.getTime() + 1);
    expect(await world.app(find(hashToken('secret'), tooLate))).toEqual([]);
    await withMachines('destroying')(world);
    expect(await world.app(find(hashToken('secret')))).toEqual([]);
  },
  'claim_connector_refresh(p_token_hash text, p_now timestamp with time zone)': async (world) => {
    const claim = (hash: string) => sql`select * from claim_connector_refresh(${hash}, ${world.now})`;
    await byToken('connector_refreshes', claim, ['connector_id', 'organization_id', 'user_id'])(world);
    expect(await world.app(claim(hashToken('secret')))).toEqual([]);
    expect(organizations(await table(world, 'connector_refreshes'))).toEqual([world.globex.organizationId]);
  },
  'claim_connector_oauth_state(p_state_hash text)': async (world) => {
    const claim = (hash: string) => sql`select * from claim_connector_oauth_state(${hash})`;
    await world.owner(sql`
      update connector_oauth_states set state_hash = ${hashToken('state')}
      where organization_id = ${world.acme.organizationId}`);
    expect(await world.app(claim(hashToken('guess')))).toEqual([]);
    const found = await world.app(claim(hashToken('state')));
    expect(organizations(found)).toEqual([world.acme.organizationId]);
    expect(await world.app(claim(hashToken('state')))).toEqual([]);
    expect(organizations(await table(world, 'connector_oauth_states'))).toEqual([
      world.globex.organizationId,
    ]);
  },
  'claim_git_oauth_state(p_state_hash text)': async (world) => {
    const claim = (hash: string) => sql`select * from claim_git_oauth_state(${hash})`;
    await world.owner(sql`
      update git_oauth_states set state_hash = ${hashToken('state')}
      where organization_id = ${world.acme.organizationId}`);
    expect(await world.app(claim(hashToken('guess')))).toEqual([]);
    const found = await world.app(claim(hashToken('state')));
    expect(organizations(found)).toEqual([world.acme.organizationId]);
    expect(await world.app(claim(hashToken('state')))).toEqual([]);
    expect(organizations(await table(world, 'git_oauth_states'))).toEqual([world.globex.organizationId]);
  },
  'find_api_token(p_prefix text, p_token_hash text, p_now timestamp with time zone)': async (world) => {
    const { organizationId } = world.acme;
    const find = (prefix: string, hash: string, at = world.now) =>
      sql`select * from find_api_token(${prefix}, ${hash}, ${at})`;
    await world.owner(sql`
      update api_tokens set prefix = 'mine', token_hash = ${hashToken('secret')}, expires_at = ${world.later}
      where organization_id = ${organizationId}`);
    const found = await world.app(find('mine', hashToken('secret')));
    expect(organizations(found)).toEqual([organizationId]);
    expect(columns(found)).toEqual(['organization_id', 'token_id']);
    expect(await world.app(find('mine', hashToken('guess')))).toEqual([]);
    expect(await world.app(find('other', hashToken('secret')))).toEqual([]);
    expect(await world.app(find('mine', hashToken('secret'), world.later))).toEqual([]);
    await world.owner(sql`update api_tokens set revoked_at = ${world.now}`);
    expect(await world.app(find('mine', hashToken('secret')))).toEqual([]);
  },
  'webhook_endpoint_organization(p_id uuid)': async (world) => {
    const [endpoint] = await world.owner(
      sql`select id from webhook_endpoints where organization_id = ${world.acme.organizationId}`,
    );
    const ask = (id: unknown) => sql`select webhook_endpoint_organization(${id}) as id`;
    expect(await world.app(ask(endpoint?.['id']))).toEqual([{ id: world.acme.organizationId }]);
    expect(await world.app(ask(newId()))).toEqual([{ id: null }]);
    await world.owner(sql`update webhook_endpoints set removed_at = now()`);
    expect(await world.app(ask(endpoint?.['id']))).toEqual([{ id: null }]);
  },

  'open_secret(p_id uuid, p_now timestamp with time zone)': async (world) => {
    const [secret] = await world.owner(
      sql`select id from secrets where organization_id = ${world.acme.organizationId}`,
    );
    const open = sql`select * from open_secret(${secret?.['id']}, ${world.now})`;
    const before = await table(world, 'secrets');
    expect(await world.app(open)).toEqual([]);
    expect(await world.app(open, world.globex)).toEqual([]);
    expect(await table(world, 'secrets')).toEqual(before);
    const opened = await world.app(open, world.acme);
    expect(columns(opened)).toEqual(['ciphertext', 'key_id', 'nonce', 'version', 'wrapped_key']);
    await world.owner(sql`update secrets set revoked_at = now()`);
    expect(await world.app(open, world.acme)).toEqual([]);
  },

  'machines_idle_due(p_now timestamp with time zone, p_limit integer)': dueMachines(
    'running',
    'paused',
    ({ now }) => sql`select * from machines_idle_due(${now}, 10)`,
  ),
  'machines_lifetime_due(p_now timestamp with time zone, p_limit integer)': dueMachines(
    'paused',
    'destroying',
    ({ now }) => sql`select * from machines_lifetime_due(${now}, 10)`,
  ),
  'machines_live(p_after uuid, p_limit integer)': dueMachines(
    'destroying',
    'destroyed',
    () => sql`select * from machines_live(null, 10)`,
  ),
  'machines_silent(p_since timestamp with time zone, p_limit integer)': dueMachines(
    'running',
    'paused',
    ({ now }) => sql`select * from machines_silent(${now}, 10)`,
  ),
  'machines_by_key(p_keys text[])': async (world) => {
    const [machine] = await world.owner(
      sql`select machine_key from session_vms where organization_id = ${world.acme.organizationId}`,
    );
    const find = (key: unknown) => sql`select * from machines_by_key(array[${key}]::text[])`;
    const found = await world.app(find(machine?.['machine_key']));
    expect(organizations(found)).toEqual([world.acme.organizationId]);
    expect(columns(found)).toEqual(MACHINE);
    expect(await world.app(find('unknown:1'))).toEqual([]);
  },
  // Numbers only: what an organization has cannot be told from them.
  'count_sessions()': async (world) => {
    const rows = await world.app(sql`select * from count_sessions()`);
    expect(rows).toEqual([{ status: 'open', sessions: 2 }]);
  },
  'count_live_machines()': async (world) => {
    await withMachines('paused')(world);
    const rows = await world.app(sql`select * from count_live_machines()`);
    expect(rows).toEqual([{ status: 'paused', provider: 'local', machines: 2 }]);
    await withMachines('destroyed')(world);
    expect(await world.app(sql`select * from count_live_machines()`)).toEqual([]);
  },
  'measure_jobs(p_now timestamp with time zone)': async (world) => {
    await leased(world);
    const measure = (at: Date) => sql`select * from measure_jobs(${at})`;
    const probe = { kind: 'probe', later: 0 };
    expect(await world.app(measure(world.now))).toEqual([
      { ...probe, waiting: 0, running: 2, oldest_seconds: 0 },
    ]);
    const seconds = (world.later.getTime() - world.now.getTime()) / 1000;
    expect(await world.app(measure(world.later))).toEqual([
      { ...probe, waiting: 2, running: 0, oldest_seconds: seconds },
    ]);
  },
  'provider_profile_refs(p_after uuid, p_limit integer)': async (world) => {
    const rows = await world.app(sql`select * from provider_profile_refs(null, 10)`);
    expect(organizations(rows)).toEqual(bothOf(world));
    expect(columns(rows)).toEqual(['id', 'organization_id']);
  },
  'approvals_overdue(p_now timestamp with time zone, p_limit integer)': async (world) => {
    const find = (at: Date) => sql`select * from approvals_overdue(${at}, 10)`;
    await world.owner(sql`update approvals set expires_at = ${world.later}`);
    expect(await world.app(find(world.now))).toEqual([]);
    const rows = await world.app(find(world.later));
    expect(organizations(rows)).toEqual(bothOf(world));
    expect(columns(rows)).toEqual(['id', 'organization_id', 'session_id']);
  },

  'stale_access_grants(p_now timestamp with time zone, p_limit integer)': async (world) => {
    const find = (at: Date) => sql`select * from stale_access_grants(${at}, 10)`;
    await world.owner(
      sql`update access_grants set expires_at = ${world.later}, ticket_expires_at = ${world.later}`,
    );
    expect(await world.app(find(world.now))).toEqual([]);
    const rows = await world.app(find(world.later));
    expect(organizations(rows)).toEqual(bothOf(world));
    expect(columns(rows)).toEqual(['id', 'organization_id']);
  },

  'open_page_grants(p_now timestamp with time zone, p_changed uuid, p_limit integer)': async (world) => {
    const find = (changed: string | null, at = world.now) =>
      sql`select * from open_page_grants(${at}, ${changed}::uuid, 10)`;
    expect(await world.app(find(null))).toEqual([]);
    await world.owner(
      sql`update access_grants set kind = 'page', target_port = 3000, expires_at = ${world.later}`,
    );
    const rows = await world.app(find(null));
    expect(organizations(rows)).toEqual(bothOf(world));
    expect(columns(rows)).toEqual(['id', 'organization_id']);
    expect(organizations(await world.app(find(world.acme.organizationId)))).toEqual([
      world.acme.organizationId,
    ]);
    expect(await world.app(find(newId()))).toEqual([]);
    expect(await world.app(find(null, world.later))).toEqual([]);
  },

  'open_shared_grants(p_now timestamp with time zone, p_changed uuid, p_limit integer)': async (world) => {
    const find = (changed: string | null, at = world.now) =>
      sql`select * from open_shared_grants(${at}, ${changed}::uuid, 10)`;
    expect(await world.app(find(null))).toEqual([]);
    await world.owner(sql`update access_grants set kind = 'ssh', expires_at = ${world.later}`);
    const rows = await world.app(find(null));
    expect(organizations(rows)).toEqual(bothOf(world));
    expect(columns(rows)).toEqual(['id', 'organization_id']);
    expect(organizations(await world.app(find(world.acme.organizationId)))).toEqual([
      world.acme.organizationId,
    ]);
    expect(await world.app(find(newId()))).toEqual([]);
    expect(await world.app(find(null, world.later))).toEqual([]);
  },

  'open_page_named(p_name text, p_now timestamp with time zone)': async (world) => {
    const find = (name: string, at = world.now) => sql`select * from open_page_named(${name}, ${at})`;
    await world.owner(
      sql`update access_grants set kind = 'page', target_port = 3000, expires_at = ${world.later},
          page_name = 'of-' || organization_id`,
    );
    const mine = `of-${world.acme.organizationId}`;
    const rows = await world.app(find(mine));
    expect(rows).toHaveLength(1);
    expect(columns(rows)).toEqual(['id', 'organization_id']);
    expect(organizations(rows)).toEqual([world.acme.organizationId]);
    expect(await world.app(find('of-nobody'))).toEqual([]);
    expect(await world.app(find(mine, world.later))).toEqual([]);
    await world.owner(sql`update access_grants set ended_at = ${world.now}, end_reason = 'closed'`);
    expect(await world.app(find(mine))).toEqual([]);
  },

  'open_ssh_login(p_hash text, p_now timestamp with time zone)': async (world) => {
    const find = (hash: string, at = world.now) => sql`select * from open_ssh_login(${hash}, ${at})`;
    await world.owner(
      sql`update access_grants set expires_at = ${world.later}, ticket_hash = 'of-' || organization_id`,
    );
    const mine = `of-${world.acme.organizationId}`;
    // The hash of a ticket for something else logs nobody in.
    expect(await world.app(find(mine))).toEqual([]);
    await world.owner(sql`update access_grants set kind = 'ssh'`);
    const rows = await world.app(find(mine));
    expect(columns(rows)).toEqual(['id', 'organization_id']);
    expect(organizations(rows)).toEqual([world.acme.organizationId]);
    expect(await world.app(find(mine, world.later))).toEqual([]);
    await world.owner(sql`update access_grants set ended_at = ${world.now}, end_reason = 'closed'`);
    expect(await world.app(find(mine))).toEqual([]);
  },

  'disabled_ssh_login(p_hash text, p_now timestamp with time zone)': async (world) => {
    const find = (hash: string, at = world.now) => sql`select * from disabled_ssh_login(${hash}, ${at})`;
    await world.owner(
      sql`update access_grants set kind = 'ssh', expires_at = ${world.later},
          ticket_hash = 'of-' || organization_id`,
    );
    const mine = `of-${world.acme.organizationId}`;
    // Neither one that still works nor one that somebody ended.
    expect(await world.app(find(mine))).toEqual([]);
    await world.owner(sql`update access_grants set ended_at = ${world.now}, end_reason = 'closed'`);
    expect(await world.app(find(mine))).toEqual([]);
    await world.owner(sql`update access_grants set end_reason = 'disabled'`);
    const rows = await world.app(find(mine));
    expect(columns(rows)).toEqual(['id', 'organization_id']);
    expect(organizations(rows)).toEqual([world.acme.organizationId]);
    expect(await world.app(find('of-nobody'))).toEqual([]);
    expect(await world.app(find(mine, world.later))).toEqual([]);
  },

  'organization_of_session(p_session uuid)': async (world) => {
    const find = (id: string) => sql`select organization_of_session(${id}::uuid) as found`;
    const [mine] = await world.owner(
      sql`select id from sessions where organization_id = ${world.acme.organizationId} limit 1`,
    );
    expect(await world.app(find(String(mine?.['id'])))).toEqual([{ found: world.acme.organizationId }]);
    expect(await world.app(find(newId()))).toEqual([{ found: null }]);
  },

  'claim_jobs(p_worker text, p_now timestamp with time zone, p_lease_seconds integer, p_limit integer)':
    async (world) => {
      await leased(world);
      const claim = (at: Date) => sql`select * from claim_jobs('me', ${at}, 60, 10)`;
      expect(await world.app(claim(world.now))).toEqual([]);
      const claimed = await world.app(claim(world.later));
      expect(organizations(claimed)).toEqual(bothOf(world));
      expect(columns(claimed)).toEqual(JOB);
      expect(await world.app(claim(world.later))).toEqual([]);
    },
  'claim_jobs(p_worker text, p_now timestamp with time zone, p_lease_seconds integer, p_limit integer, p_kind text, p_only boolean)':
    async (world) => {
      await leased(world);
      const claim = (only: boolean) =>
        sql`select * from claim_jobs('me', ${world.later}, 60, 10, 'probe', ${only})`;
      expect(await world.app(claim(false))).toEqual([]);
      const claimed = await world.app(claim(true));
      expect(organizations(claimed)).toEqual(bothOf(world));
      expect(columns(claimed)).toEqual(JOB);
    },
  'renew_job_lease(p_id uuid, p_worker text, p_attempt integer, p_leased_until timestamp with time zone)':
    onlyForHolder(
      (id, worker, attempt, { later }) =>
        sql`select renew_job_lease(${id}, ${worker}, ${attempt}, ${new Date(later.getTime() + 1)}) as held`,
    ),
  'complete_job(p_id uuid, p_worker text, p_attempt integer, p_now timestamp with time zone)': onlyForHolder(
    (id, worker, attempt, { now }) => sql`select complete_job(${id}, ${worker}, ${attempt}, ${now}) as held`,
  ),
  'fail_job(p_id uuid, p_worker text, p_attempt integer, p_error text, p_now timestamp with time zone, p_retry_at timestamp with time zone)':
    onlyForHolder(
      (id, worker, attempt, { now }) =>
        sql`select fail_job(${id}, ${worker}, ${attempt}, 'x', ${now}, null) as held`,
    ),
  'defer_job(p_id uuid, p_worker text, p_attempt integer, p_reason text, p_run_at timestamp with time zone)':
    onlyForHolder(
      (id, worker, attempt, { later }) =>
        sql`select defer_job(${id}, ${worker}, ${attempt}, 'x', ${later}) as held`,
    ),
  'enqueue_system_job(p_id uuid, p_kind text, p_key text, p_payload jsonb, p_run_at timestamp with time zone)':
    async (world) => {
      await leased(world);
      const before = await table(world, 'jobs');
      // The same kind and key as the tenants' jobs, and still another job.
      const made = await world.app(
        sql`select * from enqueue_system_job(${newId()}, 'probe', 'k', '{}', ${world.now})`,
      );
      expect(made).toMatchObject([{ organization_id: null }]);
      const others = (await table(world, 'jobs')).filter((row) => row['organization_id'] !== null);
      expect(others).toEqual(before);
    },
  'ensure_partitions(months_ahead integer)': async (world) => {
    const made = await world.app(sql`select * from ensure_partitions(12)`);
    expect(made.length).toBeGreaterThan(0);
    const isolated = await world.owner(sql`
      select bool_and(relrowsecurity and relforcerowsecurity) as all from pg_class where relispartition
        and relkind = 'r'`);
    expect(isolated).toEqual([{ all: true }]);
  },

  'platform_settings()': async (world) => {
    expect(await world.app(sql`select * from platform_settings()`)).toEqual([]);
    await write(world, { value: 60, locked: false });
    const rows = await world.app(sql`select * from platform_settings()`);
    expect(rows).toMatchObject([{ organization_id: null, scope: 'platform', value: 60 }]);
  },
  'write_platform_setting(p_id uuid, p_change_set_id uuid, p_actor uuid, p_via text, p_rollback_to uuid, p_key text, p_schema_version integer, p_before jsonb, p_after jsonb, p_now timestamp with time zone)':
    async (world) => {
      const ofTenants = async () =>
        (await table(world, 'settings_values')).filter((row) => row['organization_id'] !== null);
      const before = await ofTenants();
      expect(organizations(before)).toEqual(bothOf(world));
      // The key that both organizations have set too.
      await write(world, { value: 60, locked: false });
      await write(world, null);
      expect(await ofTenants()).toEqual(before);
    },
  'platform_settings_changes()': async (world) => {
    expect(await world.app(sql`select * from platform_settings_changes()`)).toEqual([]);
    await write(world, { value: 60, locked: false });
    expect(organizations(await world.app(sql`select * from platform_settings_changes()`))).toEqual([null]);
  },
  'settings_below_platform(p_keys text[])': async (world) => {
    const find = (key: string) => sql`select * from settings_below_platform(array[${key}]::text[])`;
    const rows = await world.app(find('session.idleTimeoutSeconds'));
    expect(organizations(rows)).toEqual(bothOf(world));
    // Nothing about who set it.
    expect(columns(rows)).toEqual(['key', 'organization_id', 'scope', 'scope_id', 'value']);
    expect(await world.app(find('session.maxLifetimeSeconds'))).toEqual([]);
  },
  'open_session_settings(p_keys text[])': async (world) => {
    await world.owner(sql`
      update sessions set settings = '{"session.idleTimeoutSeconds": {"value": 900}}'::jsonb`);
    const rows = await world.app(
      sql`select * from open_session_settings(array['session.idleTimeoutSeconds'])`,
    );
    // Numbers only: not which sessions, nor whose.
    expect(rows).toHaveLength(1);
    expect(columns(rows)).toEqual(['key', 'sessions', 'value']);
    expect(Number(rows[0]?.['sessions'])).toBe(2);
  },
  'close_finished_usage()': async (world) => {
    const open = async () =>
      organizations(await world.owner(sql`select organization_id from usage_records where ended_at is null`));
    const close = sql`select close_finished_usage() as closed`;
    expect(await open()).toEqual(bothOf(world));
    expect(await world.app(close)).toEqual([{ closed: 0 }]);
    await world.owner(sql`
      update session_vms set status = 'destroyed', destroyed_at = ${world.later}
      where organization_id = ${world.acme.organizationId}`);
    expect(await world.app(close)).toEqual([{ closed: 1 }]);
    expect(await open()).toEqual([world.globex.organizationId]);
  },
  'purge_deliveries(p_before timestamp with time zone)': async (world) => {
    const purge = sql`select purge_deliveries(${world.now})::integer as purged`;
    await world.owner(sql`update webhook_deliveries set received_at = ${world.later}`);
    await world.owner(sql`update event_deliveries set created_at = ${world.later},
      status = 'delivered', next_attempt_at = null, finished_at = ${world.later}`);
    expect(await world.app(purge)).toEqual([{ purged: 0 }]);
    const past = new Date(world.now.getTime() - 1);
    const { organizationId } = world.acme;
    await world.owner(sql`
      update webhook_deliveries set received_at = ${past} where organization_id = ${organizationId}`);
    await world.owner(sql`
      update event_deliveries set created_at = ${past}, status = 'pending', next_attempt_at = ${past},
        finished_at = null
      where organization_id = ${organizationId}`);
    // What waits to be sent stays, however old it is.
    expect(await world.app(purge)).toEqual([{ purged: 1 }]);
    expect(organizations(await table(world, 'webhook_deliveries'))).toEqual([world.globex.organizationId]);
    expect(organizations(await table(world, 'event_deliveries'))).toEqual(bothOf(world));
  },
  'purge_unsent_attachments(p_before timestamp with time zone, p_limit integer)': async (world) => {
    const purge = (before: Date) => sql`select purge_unsent_attachments(${before}, 10)::integer as purged`;
    expect(await world.app(purge(world.now))).toEqual([{ purged: 0 }]);
    const [message] = await world.owner(
      sql`select id, session_id from messages where organization_id = ${world.acme.organizationId}`,
    );
    await world.owner(sql`
      update attachments set position = 0, session_id = ${message?.['session_id']},
        message_id = ${message?.['id']}
      where organization_id = ${world.acme.organizationId}`);
    // One that was sent stays, however old it is.
    expect(await world.app(purge(world.later))).toEqual([{ purged: 1 }]);
    expect(organizations(await table(world, 'attachments'))).toEqual([world.acme.organizationId]);
    expect(organizations(await table(world, 'attachment_contents'))).toEqual([world.acme.organizationId]);
  },
  'claim_secret_leases(p_now timestamp with time zone, p_retry_at timestamp with time zone, p_limit integer)':
    async (world) => {
      const claim = (at: Date, retryAt = at) => sql`select * from claim_secret_leases(${at}, ${retryAt}, 10)`;
      const undone = sql`update secret_leases set next_attempt_at = ${world.now}, expires_at = null`;
      const mine = sql`organization_id = ${world.acme.organizationId}`;
      await world.owner(sql`update turns set status = 'running'`);
      expect(await world.app(claim(world.now))).toEqual([]);

      await world.owner(sql`update turns set status = 'completed' where ${mine}`);
      const found = await world.app(claim(world.now, world.later));
      expect(organizations(found)).toEqual([world.acme.organizationId]);
      expect(columns(found)).toEqual(['id', 'organization_id']);
      // Somebody has it.
      expect(await world.app(claim(world.now))).toEqual([]);
      expect(await world.app(claim(world.later))).toHaveLength(1);

      await world.owner(sql`update turns set status = 'running'`);
      await world.owner(undone);
      await world.owner(sql`update secret_sources set disabled_at = ${world.now} where ${mine}`);
      expect(organizations(await world.app(claim(world.now)))).toEqual([world.acme.organizationId]);

      await world.owner(sql`update secret_sources set disabled_at = null`);
      await world.owner(undone);
      await world.owner(sql`update secret_leases set expires_at = ${world.now} where ${mine}`);
      expect(organizations(await world.app(claim(world.now)))).toEqual([world.acme.organizationId]);

      // One that a whole machine has: it ends with the machine, or when the session does not get it any more.
      await world.owner(undone);
      await world.owner(sql`update secret_leases l set turn_id = null, machine_id =
        (select id from session_vms m where m.session_id = l.session_id limit 1)`);
      await world.owner(sql`update session_vms set status = 'running'`);
      expect(await world.app(claim(world.now))).toEqual([]);
      await world.owner(sql`update secret_leases set released_at = ${world.now} where ${mine}`);
      expect(organizations(await world.app(claim(world.now)))).toEqual([world.acme.organizationId]);
      await world.owner(sql`update secret_leases set released_at = null`);
      await world.owner(undone);
      await world.owner(sql`update session_vms set status = 'paused' where ${mine}`);
      expect(organizations(await world.app(claim(world.now)))).toEqual([world.acme.organizationId]);

      await world.owner(sql`update secret_leases set ended_at = now(), outcome = 'expired'`);
      expect(await world.app(claim(world.later))).toEqual([]);
    },
};

const write = (world: World, after: object | null) =>
  world.app(sql`select write_platform_setting(
    ${newId()}, ${newId()}, ${world.acme.userId}, 'api', null, 'session.idleTimeoutSeconds', 1,
    null, ${after && JSON.stringify(after)}::jsonb, ${world.now})`);

describe('gate 1: functions that pass by row-level security', () => {
  let db: MigratedDatabase;
  let tenants: { acme: TestTenant; globex: TestTenant };
  const now = new Date();

  beforeAll(async () => {
    db = await createMigratedDatabase();
    tenants = await loadTenants(db.owner);
    await populateTenant(db.app, tenants.acme, now);
    await populateTenant(db.app, tenants.globex, now);
  });
  afterAll(() => db.drop());

  it('has a case for every one of them', async () => {
    const { rows } = await sql<{ signature: string }>`
      select proname || '(' || pg_get_function_identity_arguments(oid) || ')' as signature
      from pg_proc where pronamespace = 'public'::regnamespace and prosecdef`.execute(db.owner);
    expect(rows.map(({ signature }) => signature).sort()).toEqual(Object.keys(CASES).sort());
  });

  it.each(Object.entries(CASES))('%s', async (_signature, check) => {
    const trx = await db.owner.startTransaction().execute();
    try {
      const as = async (role: string, organizationId: string, statement: RawBuilder<unknown>) => {
        await sql`select set_config('role', ${role}, true)`.execute(trx);
        await sql`select set_config('app.organization_id', ${organizationId}, true)`.execute(trx);
        const { rows } = await statement.execute(trx);
        await sql`reset role`.execute(trx);
        return rows as Row[];
      };
      await check({
        trx,
        ...tenants,
        now,
        later: new Date(now.getTime() + 60_000),
        owner: (statement) => as('none', '', statement),
        app: (statement, tenant) => as('yoke_app', tenant?.organizationId ?? '', statement),
      });
    } finally {
      await trx.rollback().execute();
    }
  });
});
