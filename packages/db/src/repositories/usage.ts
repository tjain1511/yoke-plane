import type { MachineStatus, UsageGroupBy as Grouping } from '@yoke/contracts';
import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId } from '../values.ts';

/** Whether a machine in this status counts as used, and how. An order nobody took up is not. */
function usageState(status: MachineStatus): 'running' | 'paused' | null {
  if (status === 'paused') return 'paused';
  return status === 'requested' || status === 'destroyed' || status === 'failed' ? null : 'running';
}

/**
 * Brings the usage record of a machine in line with its new status, in the transaction that changes
 * it. Saying the same twice changes nothing.
 */
export async function trackUsage(
  trx: Trx,
  tenant: TenantScope,
  { machineId, status, now }: { machineId: string; status: MachineStatus; now: Date },
): Promise<void> {
  const state = usageState(status);
  if (state) {
    await trx
      .insertInto('usage_records')
      .columns([
        'id',
        'organization_id',
        'session_vm_id',
        'session_id',
        'project_id',
        'user_id',
        'harness',
        'provider_kind',
        'provider_profile_id',
        'started_at',
      ])
      .expression((eb) =>
        eb
          .selectFrom('session_vms as vm')
          .innerJoin('sessions as s', 's.id', 'vm.session_id')
          .innerJoin('provider_profile_versions as v', 'v.id', 'vm.profile_version_id')
          .innerJoin('provider_profiles as p', 'p.id', 'v.profile_id')
          .select([
            sql<string>`${newId()}::uuid`.as('id'),
            'vm.organization_id',
            'vm.id as session_vm_id',
            'vm.session_id',
            's.project_id',
            's.owner_user_id',
            's.harness',
            'p.kind',
            'p.id as provider_profile_id',
            sql<Date>`${now}::timestamptz`.as('started_at'),
          ])
          .where('vm.organization_id', '=', tenant.organizationId)
          .where('vm.id', '=', machineId),
      )
      .onConflict((conflict) => conflict.column('session_vm_id').doNothing())
      .execute();
  }
  const record = await trx
    .selectFrom('usage_records')
    .select(['id', 'ended_at'])
    .where('organization_id', '=', tenant.organizationId)
    .where('session_vm_id', '=', machineId)
    .executeTakeFirst();
  if (!record || record.ended_at) return;
  let ending = trx
    .updateTable('usage_segments')
    // Services do not share a clock. A segment must not end before it began.
    .set({ ended_at: sql<Date>`greatest(started_at, ${now})` })
    .where('organization_id', '=', tenant.organizationId)
    .where('record_id', '=', record.id)
    .where('ended_at', 'is', null);
  if (state) ending = ending.where('state', '<>', state);
  await ending.execute();
  if (state) {
    await trx
      .insertInto('usage_segments')
      .values({
        id: newId(),
        organization_id: tenant.organizationId,
        record_id: record.id,
        state,
        started_at: now,
        ended_at: null,
      })
      .onConflict((conflict) => conflict.column('record_id').where('ended_at', 'is', null).doNothing())
      .execute();
  } else {
    await trx
      .updateTable('usage_records')
      .set({ ended_at: sql<Date>`greatest(started_at, ${now})` })
      .where('organization_id', '=', tenant.organizationId)
      .where('id', '=', record.id)
      .execute();
  }
}

/** Cross-tenant, for the reconciler: closes the records of machines that are gone. Returns how many. */
export async function closeFinishedUsage(db: Db): Promise<number> {
  const { rows } = await sql<{ closed: number }>`select close_finished_usage() as closed`.execute(db);
  return rows[0]?.closed ?? 0;
}

/** What machines can be grouped by. */
export type MachineGroupBy = Exclude<Grouping, 'model' | 'account'>;

export interface UsagePeriod {
  from: Date;
  to: Date;
}

/** Seconds of a segment inside a period. One that is still open lasts until `now`. */
const secondsIn = ({ from, to }: UsagePeriod, now: Date) => sql<number>`
  greatest(0, extract(epoch from
    least(coalesce(seg.ended_at, ${now}::timestamptz), ${to}::timestamptz)
    - greatest(seg.started_at, ${from}::timestamptz)
  ))::float8`;

/** Running time of all machines of the organization in a period. */
export async function sumRunningSeconds(
  trx: Trx,
  tenant: TenantScope,
  { now, ...period }: UsagePeriod & { now: Date },
): Promise<number> {
  const { seconds } = await trx
    .selectFrom('usage_segments as seg')
    .select(sql<number>`coalesce(sum(${secondsIn(period, now)}), 0)::float8`.as('seconds'))
    .where('seg.organization_id', '=', tenant.organizationId)
    .where('seg.state', '=', 'running')
    .where('seg.started_at', '<', period.to)
    .where((eb) => eb.or([eb('seg.ended_at', 'is', null), eb('seg.ended_at', '>', period.from)]))
    .executeTakeFirstOrThrow();
  return seconds;
}

/** Usage of one group on one provider profile, which has one rate. */
export interface UsageLine {
  key: string;
  label: string;
  profileId: string;
  runningSeconds: number;
  pausedSeconds: number;
  machines: number;
  turns: number;
}

export async function listUsage(
  trx: Trx,
  tenant: TenantScope,
  query: UsagePeriod & { now: Date; groupBy: MachineGroupBy; userId?: string | undefined },
): Promise<UsageLine[]> {
  const { from, to, now, userId } = query;
  const key = sql.raw(
    { user: 'user_id', project: 'project_id', profile: 'provider_profile_id', harness: 'harness' }[
      query.groupBy
    ],
  );
  const mine = userId === undefined ? sql`` : sql`and user_id = ${userId}`;
  const { rows } = await sql<UsageLine>`
    with machine as (
      select r.${key}::text as key, r.provider_profile_id as profile_id,
        coalesce(sum(${secondsIn(query, now)}) filter (where seg.state = 'running'), 0)::float8 as running,
        coalesce(sum(${secondsIn(query, now)}) filter (where seg.state = 'paused'), 0)::float8 as paused,
        count(distinct r.id)::integer as machines
      from usage_records r join usage_segments seg on seg.record_id = r.id
      where r.organization_id = ${tenant.organizationId} ${mine}
        and seg.started_at < ${to} and coalesce(seg.ended_at, ${now}) > ${from}
      group by 1, 2
    ), turn as (
      select ran.${key}::text as key, ran.provider_profile_id as profile_id, count(*)::integer as turns
      from (
        select s.project_id, s.owner_user_id as user_id, s.harness,
          -- Where it ran. The session may have moved to another profile since.
          coalesce(v.profile_id, s.provider_profile_id) as provider_profile_id
        from turns t join sessions s on s.id = t.session_id
          left join session_vms vm on vm.session_id = t.session_id and vm.generation = t.generation
          left join provider_profile_versions v on v.id = vm.profile_version_id
        where t.organization_id = ${tenant.organizationId}
          and t.created_at >= ${from} and t.created_at < ${to}
      ) ran
      where true ${mine}
      group by 1, 2
    )
    select key, key as label, profile_id as "profileId",
      coalesce(running, 0) as "runningSeconds", coalesce(paused, 0) as "pausedSeconds",
      coalesce(machines, 0) as machines, coalesce(turns, 0) as turns
    from machine full join turn using (key, profile_id)
    order by key, profile_id`.execute(trx);
  const labels = await labelsOf(trx, tenant, query.groupBy, [...new Set(rows.map((row) => row.key))]);
  return rows.map((row) => ({ ...row, label: labels.get(row.key) ?? row.label }));
}

/** Names also of people who left: the hours stay theirs. */
export async function labelsOf(
  trx: Trx,
  { organizationId }: TenantScope,
  groupBy: Grouping,
  keys: string[],
): Promise<Map<string, string>> {
  if (groupBy === 'harness' || groupBy === 'model' || keys.length === 0) return new Map();
  if (groupBy === 'user') {
    const users = await trx
      .selectFrom('users')
      .select(['id', 'display_name as name'])
      .where('id', 'in', keys)
      .execute();
    return new Map(users.map(({ id, name }) => [id, name]));
  }
  if (groupBy === 'account') {
    const accounts = await trx
      .selectFrom('harness_accounts')
      .select(['id', 'label'])
      .where('organization_id', '=', organizationId)
      .where('id', 'in', keys)
      .execute();
    return new Map(accounts.map(({ id, label }) => [id, label]));
  }
  const rows = await trx
    .selectFrom(groupBy === 'project' ? 'projects' : 'provider_profiles')
    .select(['id', 'name'])
    .where('organization_id', '=', organizationId)
    .where('id', 'in', keys)
    .execute();
  return new Map(rows.map(({ id, name }) => [id, name]));
}

/**
 * Makes everybody who wants a machine in this organization wait until the transaction ends, so that
 * two of them cannot both take the last place.
 */
export async function lockMachineSlots(trx: Trx, { organizationId }: TenantScope): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`yoke.slots:${organizationId}`}, 0))`.execute(
    trx,
  );
}

/**
 * Sessions that have a machine, or are about to: a turn that waits or runs brings one. Without
 * `exceptSessionId`, whose own place is not in its way.
 */
export async function countBusySessions(
  trx: Trx,
  tenant: TenantScope,
  { userId, exceptSessionId }: { userId: string; exceptSessionId?: string | undefined },
): Promise<{ organization: number; user: number }> {
  let busy = trx
    .selectFrom('sessions as s')
    .select((eb) => [
      eb.fn.countAll<number>().as('organization'),
      eb.fn.countAll<number>().filterWhere('s.owner_user_id', '=', userId).as('user'),
    ])
    .where('s.organization_id', '=', tenant.organizationId)
    .where((eb) =>
      eb.or([
        eb.exists(
          eb
            .selectFrom('session_vms as vm')
            .select('vm.id')
            .whereRef('vm.session_id', '=', 's.id')
            .where('vm.status', 'not in', ['destroyed', 'failed']),
        ),
        eb.exists(
          eb
            .selectFrom('turns as t')
            .select('t.id')
            .whereRef('t.session_id', '=', 's.id')
            .where('t.status', 'in', ['queued', 'dispatched', 'running', 'awaiting_approval']),
        ),
      ]),
    );
  if (exceptSessionId !== undefined) busy = busy.where('s.id', '<>', exceptSessionId);
  return busy.executeTakeFirstOrThrow();
}
