import type { StoredSessionStatus } from '@yoke/domain';
import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database } from '../schema.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { notifyAccessChanged } from './access-grants.ts';
import { SESSION_EVENTS_CHANNEL } from './events.ts';

/** A session as the deletion sees it, also when nobody else sees it any more. */
export interface DeletableSession {
  id: string;
  projectId: string;
  ownerUserId: string;
  status: StoredSessionStatus;
  deletionRequestedAt: Date | null;
}

/** Holds the session's row lock until the transaction ends, like `lockSession`. */
export async function lockDeletableSession(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<DeletableSession | undefined> {
  return trx
    .selectFrom('sessions')
    .select(['id', 'project_id as projectId', 'owner_user_id as ownerUserId', 'status'])
    .select('deletion_requested_at as deletionRequestedAt')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .forNoKeyUpdate()
    .executeTakeFirst();
}

/** Takes a session away from everybody. Whoever has it open is told to look again, and finds nothing. */
export async function hideSession(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, status, now }: { sessionId: string; status: StoredSessionStatus; now: Date },
): Promise<void> {
  await trx
    .updateTable('sessions')
    .set({ status, deletion_requested_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .execute();
  await notifyAccessChanged(trx, sessionId);
  await sql`select pg_notify(${SESSION_EVENTS_CHANNEL}, ${`${sessionId}:0`})`.execute(trx);
}

/** The machines of a session that may still hold something at a provider, also those that it gave up. */
export async function listLiveMachineIds(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<string[]> {
  const rows = await trx
    .selectFrom('session_vms')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('status', 'not in', ['destroyed', 'failed'])
    .orderBy('generation')
    .execute();
  return rows.map(({ id }) => id);
}

/**
 * Everything that belongs to one session alone, in an order that foreign keys allow. Images and artifacts
 * take their bytes with them. What is not here and not in `KEPT_OF_SESSION` fails a test.
 */
export const PURGED_WITH_SESSION = [
  'session_pins',
  'session_views',
  'session_connectors',
  'session_tool_grants',
  'session_skills',
  'session_plugins',
  'session_secret_bindings',
  'session_repository_servers',
  'session_unavailable',
  'turn_skills',
  'turn_plugins',
  'gateway_tokens',
  'access_grants',
  'activity_messages',
  'session_activities',
  'approvals',
  'attachments',
  'messages',
  'events',
  'artifacts',
  'workspace_requests',
  'workspace_overviews',
  'repository_operations',
  'session_repositories',
  'webhook_conversations',
] as const satisfies readonly (keyof Database)[];

/** The same for what belongs to an access grant. Goes first. */
export const PURGED_WITH_GRANT = ['access_page_visits', 'access_ssh_connections'] as const;
/** The same for what belongs to a machine and does not name the session. */
export const PURGED_WITH_MACHINE = {
  runtime_tokens: 'session_vm_id',
  machine_networks: 'machine_id',
} as const;

/** What the deletion leaves, and why (ADR 0056). */
export const KEPT_OF_SESSION: Partial<Record<keyof Database, string>> = {
  sessions: 'without its title and settings: usage and the audit log name it',
  session_vms: 'without what ran on them: usage counts them, and a provider may still list one',
  turns: 'without their errors: usage counts them',
  usage_records: 'machine time',
  turn_model_usage: 'tokens and cost',
  secret_leases: 'what a vault was asked to take back, until it did',
  webhook_deliveries: 'without the excerpt: one that comes again is not taken for a new one',
  event_deliveries: 'only those without content, which are forgotten after 30 days as all are',
  harness_account_limits: 'about the account; it names the turn that told of it',
  network_peers: 'the address is free again',
};

/** Events that say what happened and never what was said. */
const EVENTS_WITHOUT_CONTENT = ['session.created', 'session.ended', 'machine.status'] as const;

/**
 * Deletes what was said and made in a session, and leaves its row empty. Hold its lock, and make sure that
 * none of its machines and turns goes on.
 */
export async function purgeSession(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, status, now }: { sessionId: string; status: StoredSessionStatus; now: Date },
): Promise<void> {
  const { organizationId } = tenant;
  for (const table of PURGED_WITH_GRANT) {
    await sql`
      delete from ${sql.table(table)}
      where organization_id = ${organizationId} and grant_id in (
        select id from access_grants where organization_id = ${organizationId} and session_id = ${sessionId}
      )`.execute(trx);
  }
  for (const table of PURGED_WITH_SESSION) {
    await sql`
      delete from ${sql.table(table)}
      where organization_id = ${organizationId} and session_id = ${sessionId}`.execute(trx);
  }
  for (const [table, column] of Object.entries(PURGED_WITH_MACHINE)) {
    await sql`
      delete from ${sql.table(table)}
      where organization_id = ${organizationId} and ${sql.ref(column)} in (
        select id from session_vms where organization_id = ${organizationId} and session_id = ${sessionId}
      )`.execute(trx);
  }
  await trx
    .deleteFrom('event_deliveries')
    .where('organization_id', '=', organizationId)
    .where('session_id', '=', sessionId)
    .where('event_type', 'not in', EVENTS_WITHOUT_CONTENT)
    .execute();
  await trx
    .updateTable('webhook_deliveries')
    .set({ payload_excerpt: null })
    .where('organization_id', '=', organizationId)
    .where('session_id', '=', sessionId)
    .execute();
  // Answers to requests are kept to repeat them, and some of them are the session.
  await sql`
    update idempotency_keys
    set response = response || '{"title": "", "repository": null, "repositories": []}'::jsonb
    where organization_id = ${organizationId} and response ->> 'id' = ${sessionId}`.execute(trx);
  await trx
    .updateTable('turns')
    .set({ error: null })
    .where('organization_id', '=', organizationId)
    .where('session_id', '=', sessionId)
    .where('error', 'is not', null)
    .execute();
  await trx
    .updateTable('session_vms')
    .set({
      ...{ harness_session_ref: null, failure: null, work_directory: null },
      ...{ listening_ports: '[]', announced_ports: [], browser: null, mcp_servers: null },
    })
    .where('organization_id', '=', organizationId)
    .where('session_id', '=', sessionId)
    .execute();
  await sql`
    update sessions set title = '', settings = '{}', status = ${status}, deleted_at = ${now}
    where organization_id = ${organizationId} and id = ${sessionId}`.execute(trx);
}

/** How many deletions are not done, and how many of them were asked for before `delayedBefore`. */
export async function countSessionDeletions(
  trx: Trx,
  ctx: TenantContext,
  query: { owner: 'me' | 'all'; onlyProjectId?: string | undefined; delayedBefore: Date },
): Promise<{ deleting: number; delayed: number }> {
  let select = trx
    .selectFrom('sessions')
    .select((eb) => [
      eb.fn.countAll<number>().as('deleting'),
      eb.fn.countAll<number>().filterWhere('deletion_requested_at', '<', query.delayedBefore).as('delayed'),
    ])
    .where('organization_id', '=', ctx.organizationId)
    .where('status', '=', 'deleting');
  if (query.owner === 'me') select = select.where('owner_user_id', '=', ctx.userId);
  if (query.onlyProjectId !== undefined) select = select.where('project_id', '=', query.onlyProjectId);
  return select.executeTakeFirstOrThrow();
}

/** Cross-tenant, for the reconciler: deletions that are not done, by ID. */
export async function listDeletingSessions(
  db: Db,
  { after, limit }: { after: string | null; limit: number },
): Promise<(TenantScope & { id: string })[]> {
  const { rows } = await sql<TenantScope & { id: string }>`
    select id, organization_id as "organizationId" from sessions_deleting(${after}, ${limit})`.execute(db);
  return rows;
}
