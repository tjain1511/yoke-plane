import type { ResourceRef, UnavailableResource } from '@yoke/contracts';
import { sql } from 'kysely';
import type { TenantScope, Trx } from '../tenancy.ts';
import { storableText } from '../values.ts';

/** What the last turn of a session started without. */
export async function listSessionUnavailable(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<UnavailableResource[]> {
  return trx
    .selectFrom('session_unavailable')
    .select(['kind', 'resource_id as id', 'name', 'code', 'reason'])
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .orderBy('since')
    .orderBy('name')
    .execute();
}

/** Remembers those that are missing and forgets the others. Lock the session or its machine. */
export async function changeSessionUnavailable(
  trx: Trx,
  tenant: TenantScope,
  input: {
    sessionId: string;
    missing: readonly UnavailableResource[];
    over: readonly Pick<ResourceRef, 'kind' | 'id'>[];
    now: Date;
  },
): Promise<void> {
  for (const { kind, id } of input.over) {
    await trx
      .deleteFrom('session_unavailable')
      .where('organization_id', '=', tenant.organizationId)
      .where('session_id', '=', input.sessionId)
      .where('kind', '=', kind)
      .where('resource_id', '=', id)
      .execute();
  }
  if (input.missing.length === 0) return;
  await trx
    .insertInto('session_unavailable')
    .values(
      input.missing.map(({ kind, id, name, code, reason }) => ({
        organization_id: tenant.organizationId,
        session_id: input.sessionId,
        kind,
        resource_id: id,
        name: storableText(name),
        code,
        reason: storableText(reason),
        since: input.now,
      })),
    )
    .onConflict((conflict) =>
      conflict.columns(['session_id', 'kind', 'resource_id']).doUpdateSet((eb) => ({
        name: eb.ref('excluded.name'),
        code: eb.ref('excluded.code'),
        reason: eb.ref('excluded.reason'),
      })),
    )
    .execute();
}

/** How many open sessions go on without each connection. */
export async function countSessionsWithoutSource(
  trx: Trx,
  tenant: TenantScope,
): Promise<Map<string, number>> {
  const rows = await trx
    .selectFrom('session_unavailable as u')
    .innerJoin('sessions as s', (join) =>
      join.onRef('s.organization_id', '=', 'u.organization_id').onRef('s.id', '=', 'u.session_id'),
    )
    .select(['u.resource_id', sql<number>`count(*)::int`.as('sessions')])
    .where('u.organization_id', '=', tenant.organizationId)
    .where('u.kind', '=', 'connection')
    .where('s.status', '=', 'open')
    .groupBy('u.resource_id')
    .execute();
  return new Map(rows.map(({ resource_id: id, sessions }) => [id, sessions]));
}
