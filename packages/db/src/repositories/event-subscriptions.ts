import {
  EndReason,
  type EventDeliveryView,
  type EventSubscriptionView,
  type HarnessKind,
  type PublicEvent,
  type PublicEventType,
  type SessionStatus,
  type StoredSessionEvent,
  type UpdateEventSubscription,
} from '@yoke/contracts';
import { isSessionVisible } from '@yoke/domain';
import { type Selectable, sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database } from '../schema.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { isoOrNull, newId, storableText, toJson } from '../values.ts';
import { enqueueJob } from './jobs.ts';
import { idCursor, type Page } from './page.ts';

/** The job that sends one delivery. Its key is the delivery's ID. */
export const EVENT_DELIVERY_JOB = 'event.deliver';

export interface EventSubscription extends Omit<EventSubscriptionView, 'createdAt'> {
  secretId: string;
  createdAt: Date;
}

const toSubscription = (row: Selectable<Database['event_subscriptions']>): EventSubscription => ({
  id: row.id,
  name: row.name,
  url: row.url,
  eventTypes: row.event_types,
  projectId: row.project_id,
  includeContent: row.include_content,
  enabled: row.disabled_reason === null,
  disabledReason: row.disabled_reason,
  consecutiveFailures: row.consecutive_failures,
  secretId: row.secret_id,
  createdAt: row.created_at,
});

/** Subscriptions that were not removed, newest first. */
export async function listEventSubscriptions(
  trx: Trx,
  tenant: TenantScope,
  filter: { id?: string } = {},
): Promise<EventSubscription[]> {
  let select = trx
    .selectFrom('event_subscriptions')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('removed_at', 'is', null);
  if (filter.id !== undefined) select = select.where('id', '=', filter.id);
  return (await select.orderBy('id', 'desc').execute()).map(toSubscription);
}

export async function createEventSubscription(
  trx: Trx,
  ctx: TenantContext,
  input: {
    name: string;
    url: string;
    eventTypes: readonly PublicEventType[];
    projectId: string | null;
    includeContent: boolean;
    enabled: boolean;
    secretId: string;
    now: Date;
  },
): Promise<EventSubscription> {
  const row = await trx
    .insertInto('event_subscriptions')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      name: storableText(input.name),
      url: input.url,
      event_types: toJson([...input.eventTypes]),
      project_id: input.projectId,
      include_content: input.includeContent,
      secret_id: input.secretId,
      disabled_reason: input.enabled ? null : 'user',
      created_by: ctx.userId,
      created_at: input.now,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return toSubscription(row);
}

export async function updateEventSubscription(
  trx: Trx,
  tenant: TenantScope,
  subscriptionId: string,
  { enabled, ...patch }: UpdateEventSubscription & { removedAt?: Date },
): Promise<EventSubscription> {
  const row = await trx
    .updateTable('event_subscriptions')
    .set((eb) => ({
      include_content: patch.includeContent ?? eb.ref('include_content'),
      name: patch.name === undefined ? undefined : storableText(patch.name),
      url: patch.url,
      event_types: patch.eventTypes && toJson(patch.eventTypes),
      project_id: patch.projectId,
      removed_at: patch.removedAt,
      ...(enabled === true && { disabled_reason: null, consecutive_failures: 0 }),
      // Keeps the reason of one that the platform disabled.
      ...(enabled === false && {
        disabled_reason: sql<'user' | 'failures'>`coalesce(disabled_reason, 'user')`,
      }),
    }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', subscriptionId)
    .returningAll()
    .executeTakeFirstOrThrow();
  return toSubscription(row);
}

// ---------------------------------------------------------------- Raising events

interface PublicSession {
  id: string;
  projectId: string;
  harness: HarnessKind;
  status: SessionStatus;
}

interface Raised {
  eventId: string;
  type: PublicEventType;
  sessionId: string;
  /** The parts of `data` besides the session, with and without content. */
  describe: (content: boolean) => Promise<Omit<PublicEvent['data'], 'session'>>;
}

/**
 * Queues an event for everybody who subscribed to it, in the transaction of what happened. So nothing
 * is announced that was rolled back, and nothing that was committed is forgotten.
 */
export async function raiseEvent(trx: Trx, tenant: TenantScope, event: Raised): Promise<void> {
  const { organizationId } = tenant;
  const subscriptions = await trx
    .selectFrom('event_subscriptions as es')
    .innerJoin('sessions as s', 's.organization_id', 'es.organization_id')
    .select(['es.id', 'es.include_content', 's.project_id', 's.harness', 's.status'])
    .where('es.organization_id', '=', organizationId)
    .where('es.removed_at', 'is', null)
    .where('es.disabled_reason', 'is', null)
    .where('s.id', '=', event.sessionId)
    .where((eb) => eb.or([eb('es.project_id', 'is', null), eb('es.project_id', '=', eb.ref('s.project_id'))]))
    .where(sql<boolean>`es.event_types ? ${event.type}`)
    .orderBy('es.id')
    .execute();
  const now = new Date();
  for (const row of subscriptions) {
    const session: PublicSession = {
      id: event.sessionId,
      projectId: row.project_id,
      harness: row.harness,
      status: isSessionVisible(row.status) ? row.status : 'archived',
    };
    const body: PublicEvent = {
      id: event.eventId,
      type: event.type,
      createdAt: now.toISOString(),
      organizationId,
      data: { session, ...(await event.describe(row.include_content)) },
    };
    await queueDelivery(trx, tenant, {
      subscriptionId: row.id,
      eventId: event.eventId,
      eventType: event.type,
      sessionId: event.sessionId,
      body: toJson(body),
      now,
    });
  }
}

/** The public event that a stored one is, if any. Creating and ending a session is raised elsewhere. */
export async function raiseStoredEvent(
  trx: Trx,
  tenant: TenantScope,
  { eventId, sessionId, event }: { eventId: string; sessionId: string; event: StoredSessionEvent },
): Promise<void> {
  const raise = (type: PublicEventType, describe: Raised['describe']) =>
    raiseEvent(trx, tenant, { eventId, type, sessionId, describe });
  switch (event.type) {
    case 'turn.completed':
      await raise(event.type, async (content) => {
        const text = content ? await lastAnswer(trx, tenant, event.turnId) : undefined;
        return { turn: { id: event.turnId, status: 'completed', ...(text !== undefined && { text }) } };
      });
      return;
    case 'turn.failed': {
      // The platform's own reasons are fixed words. Anything else can quote the conversation.
      const known = EndReason.safeParse(event.error).success;
      await raise(event.type, (content) =>
        Promise.resolve({
          turn: { id: event.turnId, status: 'failed', ...((content || known) && { error: event.error }) },
        }),
      );
      return;
    }
    case 'turn.interrupted':
      await raise(event.type, () => Promise.resolve({ turn: { id: event.turnId, status: 'interrupted' } }));
      return;
    case 'approval.required': {
      const { id, turnId, connector, tool, expiresAt, arguments: args } = event.approval;
      await raise(event.type, (content) =>
        Promise.resolve({
          turn: { id: turnId, status: 'awaiting_approval' },
          approval: { id, turnId, connector, tool, expiresAt, ...(content && { arguments: args }) },
        }),
      );
      return;
    }
    case 'machine.status': {
      const { generation, status, failure } = event.machine;
      await raise(event.type, () => Promise.resolve({ machine: { generation, status, failure } }));
      return;
    }
    default:
  }
}

async function lastAnswer(trx: Trx, tenant: TenantScope, turnId: string): Promise<string | undefined> {
  const row = await trx
    .selectFrom('messages')
    .select('body')
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .where('role', '=', 'assistant')
    .orderBy('seq', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.body;
}

// ---------------------------------------------------------------- Deliveries

async function queueDelivery(
  trx: Trx,
  tenant: TenantScope,
  input: {
    subscriptionId: string;
    eventId: string;
    eventType: PublicEventType;
    sessionId: string;
    body: string;
    redeliveryOf?: string;
    now: Date;
  },
): Promise<string> {
  const id = newId();
  await trx
    .insertInto('event_deliveries')
    .values({
      id,
      organization_id: tenant.organizationId,
      subscription_id: input.subscriptionId,
      event_id: input.eventId,
      event_type: input.eventType,
      session_id: input.sessionId,
      body: input.body,
      status: 'pending',
      next_attempt_at: input.now,
      redelivery_of: input.redeliveryOf ?? null,
      created_at: input.now,
    })
    .execute();
  await enqueueJob(trx, tenant, {
    kind: EVENT_DELIVERY_JOB,
    key: id,
    payload: { deliveryId: id },
    runAt: input.now,
  });
  return id;
}

export interface EventDelivery extends Omit<EventDeliveryView, 'nextAttemptAt' | 'createdAt' | 'finishedAt'> {
  subscriptionId: string;
  body: string;
  nextAttemptAt: Date | null;
  createdAt: Date;
  finishedAt: Date | null;
}

const toDelivery = (row: Selectable<Database['event_deliveries']>): EventDelivery => ({
  id: row.id,
  subscriptionId: row.subscription_id,
  eventId: row.event_id,
  eventType: row.event_type,
  sessionId: row.session_id,
  body: row.body,
  status: row.status,
  attempts: row.attempts,
  nextAttemptAt: row.next_attempt_at,
  responseStatus: row.response_status,
  error: row.error,
  redeliveryOf: row.redelivery_of,
  createdAt: row.created_at,
  finishedAt: row.finished_at,
});

export async function getEventDelivery(
  trx: Trx,
  tenant: TenantScope,
  deliveryId: string,
): Promise<EventDelivery | undefined> {
  const row = await trx
    .selectFrom('event_deliveries')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', deliveryId)
    .executeTakeFirst();
  return row && toDelivery(row);
}

/** Newest first. */
export async function listEventDeliveries(
  trx: Trx,
  tenant: TenantScope,
  query: { subscriptionId: string; id?: string; cursor?: string | undefined; limit: number },
): Promise<Page<EventDeliveryView>> {
  let select = trx
    .selectFrom('event_deliveries')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('subscription_id', '=', query.subscriptionId);
  if (query.id !== undefined) select = select.where('id', '=', query.id);
  if (query.cursor !== undefined) select = select.where('id', '<', idCursor(query.cursor));
  const rows = await select
    .orderBy('id', 'desc')
    .limit(query.limit + 1)
    .execute();
  const shown = rows.slice(0, query.limit);
  return {
    items: shown.map((row) => {
      const { subscriptionId: _subscription, body: _body, ...delivery } = toDelivery(row);
      return {
        ...delivery,
        nextAttemptAt: isoOrNull(delivery.nextAttemptAt),
        createdAt: delivery.createdAt.toISOString(),
        finishedAt: isoOrNull(delivery.finishedAt),
      };
    }),
    nextCursor: rows.length > shown.length ? (shown.at(-1)?.id ?? null) : null,
  };
}

/** Sends the same event again, with the same ID and body, as a delivery of its own. */
export const redeliverEvent = (
  trx: Trx,
  tenant: TenantScope,
  delivery: EventDelivery,
  now: Date,
): Promise<string> =>
  queueDelivery(trx, tenant, {
    subscriptionId: delivery.subscriptionId,
    eventId: delivery.eventId,
    eventType: delivery.eventType,
    sessionId: delivery.sessionId,
    body: delivery.body,
    redeliveryOf: delivery.id,
    now,
  });

/**
 * Records an attempt. `nextAttemptAt` null after a failure means that it was the last one. Changes
 * nothing when the delivery has ended. Returns how many attempts in a row the subscription failed.
 */
export async function recordDeliveryAttempt(
  trx: Trx,
  tenant: TenantScope,
  delivery: Pick<EventDelivery, 'id' | 'subscriptionId'>,
  result: { responseStatus: number | null; now: Date } & (
    { ok: true } | { ok: false; error: string; nextAttemptAt: Date | null }
  ),
): Promise<number> {
  const waiting = !result.ok && result.nextAttemptAt !== null;
  const { numUpdatedRows } = await trx
    .updateTable('event_deliveries')
    .set((eb) => ({
      status: result.ok ? 'delivered' : waiting ? 'pending' : 'failed',
      attempts: eb('attempts', '+', 1),
      next_attempt_at: result.ok ? null : result.nextAttemptAt,
      response_status: result.responseStatus,
      error: result.ok ? null : storableText(result.error),
      finished_at: waiting ? null : result.now,
    }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', delivery.id)
    .where('status', '=', 'pending')
    .executeTakeFirst();
  const row = await trx
    .updateTable('event_subscriptions')
    .set((eb) => ({
      consecutive_failures: result.ok ? 0 : eb('consecutive_failures', '+', numUpdatedRows > 0n ? 1 : 0),
    }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', delivery.subscriptionId)
    .returning('consecutive_failures')
    .executeTakeFirstOrThrow();
  return row.consecutive_failures;
}

/** Ends a delivery that will not be tried (again). */
export async function abandonDelivery(
  trx: Trx,
  tenant: TenantScope,
  { deliveryId, error, now }: { deliveryId: string; error: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('event_deliveries')
    .set({ status: 'failed', next_attempt_at: null, error, finished_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', deliveryId)
    .where('status', '=', 'pending')
    .execute();
}

/** False when it was disabled already. */
export async function disableFailingSubscription(
  trx: Trx,
  tenant: TenantScope,
  subscriptionId: string,
): Promise<boolean> {
  const { numUpdatedRows } = await trx
    .updateTable('event_subscriptions')
    .set({ disabled_reason: 'failures' })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', subscriptionId)
    .where('disabled_reason', 'is', null)
    .executeTakeFirst();
  return numUpdatedRows > 0n;
}

/** Cross-tenant housekeeping: forgets deliveries in both directions from before a time. */
export async function purgeDeliveries(db: Db, before: Date): Promise<number> {
  const { rows } = await sql<{ purged: number }>`select purge_deliveries(${before}) as purged`.execute(db);
  return rows[0]?.purged ?? 0;
}
