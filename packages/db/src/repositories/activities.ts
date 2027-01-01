import type { Activity } from '@yoke/contracts';
import { endActivity, type TurnOver } from '@yoke/domain';
import { type Selectable, sql } from 'kysely';
import type { Database } from '../schema.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newId, storableText, toJson } from '../values.ts';
import { appendEvent } from './events.ts';

const toActivity = (row: Pick<Selectable<Database['session_activities']>, 'activity'>): Activity =>
  row.activity;

/** The activities of a session that ended last are shown next to those that run. */
const RECENT_ACTIVITIES = 30;

export async function getActivity(
  trx: Trx,
  tenant: TenantScope,
  { turnId, id }: { turnId: string; id: string },
): Promise<Activity | undefined> {
  const row = await trx
    .selectFrom('session_activities')
    .select('activity')
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .where('id', '=', id)
    .executeTakeFirst();
  return row && toActivity(row);
}

/** Stores what the rules in `@yoke/domain` say an activity is now. Hold the session lock. */
export async function saveActivity(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, activity, now }: { sessionId: string; activity: Activity; now: Date },
): Promise<void> {
  const state = {
    status: activity.status,
    activity: toJson(activity),
    updated_at: now,
    stop_requested_at: activity.stopping ? now : null,
    stop_delivered_at: null,
  };
  await trx
    .insertInto('session_activities')
    .values({
      organization_id: tenant.organizationId,
      session_id: sessionId,
      turn_id: activity.turnId,
      id: activity.id,
      ...state,
    })
    .onConflict((conflict) => conflict.columns(['turn_id', 'id']).doUpdateSet(state))
    .execute();
}

/** How far it is. Neither its place among the others nor a stop that is on its way changes with that. */
export async function saveActivityProgress(trx: Trx, tenant: TenantScope, activity: Activity): Promise<void> {
  await trx
    .updateTable('session_activities')
    .set({ activity: toJson(activity) })
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', activity.turnId)
    .where('id', '=', activity.id)
    .execute();
}

/** Everything that runs and what ended last, the newest change first. */
export async function listActivities(trx: Trx, tenant: TenantScope, sessionId: string): Promise<Activity[]> {
  const activities = () =>
    trx
      .selectFrom('session_activities')
      .select(['activity', 'updated_at', 'id'])
      .where('organization_id', '=', tenant.organizationId)
      .where('session_id', '=', sessionId)
      .orderBy('updated_at', 'desc')
      .orderBy('id');
  const running = await activities().where('status', '=', 'running').execute();
  const ended = await activities().where('status', '!=', 'running').limit(RECENT_ACTIVITIES).execute();
  return [...running, ...ended].map(toActivity);
}

/** Ends what still runs in a turn that is over, and tells the session. Do it before the turn's own event. */
export async function endTurnActivities(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, turnId, over, now }: { sessionId: string; turnId: string; over: TurnOver; now: Date },
): Promise<void> {
  const rows = await trx
    .selectFrom('session_activities')
    .select('activity')
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .where('status', '=', 'running')
    .orderBy('updated_at')
    .orderBy('id')
    .execute();
  for (const row of rows) {
    const activity = endActivity(toActivity(row), over, now);
    await saveActivity(trx, tenant, { sessionId, activity, now });
    await appendEvent(trx, tenant, {
      sessionId,
      event: { v: 1, type: 'activity.updated', turnId, activity },
    });
  }
}

/** What a runtime was not told to stop yet. After a reconnect pass `redeliver`. */
export async function listDueActivityStops(
  trx: Trx,
  tenant: TenantScope,
  query: { sessionId: string; generation: number; redeliver: boolean },
): Promise<{ turnId: string; id: string }[]> {
  const rows = await trx
    .selectFrom('session_activities')
    .innerJoin('turns', 'turns.id', 'session_activities.turn_id')
    .select(['session_activities.turn_id', 'session_activities.id'])
    .where('session_activities.organization_id', '=', tenant.organizationId)
    .where('session_activities.session_id', '=', query.sessionId)
    .where('session_activities.status', '=', 'running')
    .where('session_activities.stop_requested_at', 'is not', null)
    .where('turns.generation', '=', query.generation)
    .$if(!query.redeliver, (qb) => qb.where('session_activities.stop_delivered_at', 'is', null))
    .orderBy('session_activities.stop_requested_at')
    .execute();
  return rows.map(({ turn_id: turnId, id }) => ({ turnId, id }));
}

export async function markActivityStopDelivered(
  trx: Trx,
  tenant: TenantScope,
  { turnId, id, now }: { turnId: string; id: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('session_activities')
    .set({ stop_delivered_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .where('id', '=', id)
    .execute();
}

/** What is looked at when somebody wants to know what an agent said or a command printed. */
const LAST_EVENTS = 40;

/** What an agent said and was told, in order, or the end of what a command printed. */
export async function readActivityTexts(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, turnId, id }: { sessionId: string; turnId: string; id: string },
): Promise<string[]> {
  const rows = await trx
    .selectFrom('events')
    .select('payload')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('turn_id', '=', turnId)
    .where('type', 'in', ['activity.message', 'activity.output'])
    .where(sql<string>`payload ->> 'activityId'`, '=', id)
    .orderBy('seq', 'desc')
    .limit(LAST_EVENTS)
    .execute();
  const events = rows.map(({ payload }) => payload);
  const printed = events.find((event) => event.type === 'activity.output');
  if (printed) return [printed.tail];
  return events
    .flatMap((event) => {
      if (event.type !== 'activity.message') return [];
      return [event.from === 'person' ? `(The person told it: ${event.text})` : event.text];
    })
    .reverse();
}

/** Keeps what a person writes to an agent until its runtime has it. */
export async function createActivityMessage(
  trx: Trx,
  tenant: TenantContext,
  input: { sessionId: string; turnId: string; activityId: string; body: string; now: Date },
): Promise<void> {
  await trx
    .insertInto('activity_messages')
    .values({
      id: newId(),
      organization_id: tenant.organizationId,
      session_id: input.sessionId,
      turn_id: input.turnId,
      activity_id: input.activityId,
      body: storableText(input.body),
      sent_by: tenant.userId,
      created_at: input.now,
    })
    .execute();
}

/** What agents that run were written, in order. After a reconnect pass `redeliver`. */
export async function listDueActivityMessages(
  trx: Trx,
  tenant: TenantScope,
  query: { sessionId: string; generation: number; redeliver: boolean },
): Promise<{ id: string; turnId: string; activityId: string; body: string }[]> {
  const rows = await trx
    .selectFrom('activity_messages as message')
    .innerJoin('turns', 'turns.id', 'message.turn_id')
    .select(['message.id', 'message.turn_id', 'message.activity_id', 'message.body'])
    .where('message.organization_id', '=', tenant.organizationId)
    .where('message.session_id', '=', query.sessionId)
    .where('turns.generation', '=', query.generation)
    .where('turns.status', 'in', ['dispatched', 'running', 'awaiting_approval'])
    .$if(!query.redeliver, (qb) => qb.where('message.delivered_at', 'is', null))
    .orderBy('message.id')
    .execute();
  return rows.map((row) => ({
    id: row.id,
    turnId: row.turn_id,
    activityId: row.activity_id,
    body: row.body,
  }));
}

export async function markActivityMessageDelivered(
  trx: Trx,
  tenant: TenantScope,
  { id, now }: { id: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('activity_messages')
    .set({ delivered_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .execute();
}

/** What runs in one turn, the newest first. */
export async function listRunningActivities(
  trx: Trx,
  tenant: TenantScope,
  turnId: string,
): Promise<Activity[]> {
  const rows = await trx
    .selectFrom('session_activities')
    .select('activity')
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .where('status', '=', 'running')
    .orderBy('updated_at', 'desc')
    .orderBy('id')
    .execute();
  return rows.map(toActivity);
}
