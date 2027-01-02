import { foldEvents, type SessionEventEnvelope, type StoredSessionEvent } from '@yoke/contracts';
import { type Selectable, sql } from 'kysely';
import type { Database } from '../schema.ts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId, toJson } from '../values.ts';
import { raiseStoredEvent } from './event-subscriptions.ts';

/** Something arrived for a session whose content is gone. It must not get new content. */
export class SessionDeletedError extends Error {
  constructor(sessionId: string) {
    super(`session ${sessionId} was deleted`);
    this.name = 'SessionDeletedError';
  }
}

/** Sent when events commit. The payload is `<sessionId>:<seq>`; read the event itself from the table. */
export const SESSION_EVENTS_CHANNEL = 'session_events';

const toEnvelope = (
  row: Pick<Selectable<Database['events']>, 'seq' | 'created_at' | 'payload'>,
): SessionEventEnvelope => ({
  seq: row.seq,
  at: row.created_at.toISOString(),
  event: row.payload,
});

export type BudgetWarning = Extract<StoredSessionEvent, { type: 'budget.warning' }>;

export interface NewEvent {
  sessionId: string;
  event: StoredSessionEvent;
  /**
   * Where the event came from in the runtime's stream. Appending the same position again changes
   * nothing. Leave it out for events the platform raises itself.
   */
  source?: { turnId: string; turnSeq: number };
}

/** What a session was told about the budgets of the month that ends at `resetsAt`, oldest first. */
export async function listBudgetWarnings(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, resetsAt }: { sessionId: string; resetsAt: Date },
): Promise<BudgetWarning[]> {
  const rows = await trx
    .selectFrom('events')
    .select('payload')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('type', '=', 'budget.warning')
    .orderBy('seq')
    .execute();
  return rows.flatMap(({ payload }) =>
    payload.type === 'budget.warning' && payload.resetsAt === resetsAt.toISOString() ? [payload] : [],
  );
}

/**
 * Appends with the session's next number. `created` is false when `source` was already stored, and
 * the envelope is then the stored one. Subscribers learn of it (see `raiseStoredEvent`). Locks the session row until the transaction ends.
 */
export async function appendEvent(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, event, source }: NewEvent,
): Promise<{ envelope: SessionEventEnvelope; created: boolean }> {
  const { next_event_seq: seq, status } = await trx
    .selectFrom('sessions')
    .select(['next_event_seq', 'status'])
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .forNoKeyUpdate()
    .executeTakeFirstOrThrow();
  if (status === 'deleted') throw new SessionDeletedError(sessionId);

  if (source) {
    // Only reliable after taking the lock.
    const stored = await trx
      .selectFrom('events')
      .select(['seq', 'created_at', 'payload'])
      .where('organization_id', '=', tenant.organizationId)
      .where('turn_id', '=', source.turnId)
      .where('turn_seq', '=', source.turnSeq)
      .executeTakeFirst();
    if (stored) return { envelope: toEnvelope(stored), created: false };
  }

  await trx
    .updateTable('sessions')
    .set({ next_event_seq: seq + 1 })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .execute();
  const turnId = source?.turnId ?? ('turnId' in event ? event.turnId : null);
  const id = newId();
  const row = await trx
    .insertInto('events')
    .values({
      id,
      organization_id: tenant.organizationId,
      session_id: sessionId,
      seq,
      turn_id: turnId,
      turn_seq: source?.turnSeq ?? null,
      type: event.type,
      payload: toJson(event),
    })
    .returning(['seq', 'created_at', 'payload'])
    .executeTakeFirstOrThrow();
  await sql`select pg_notify(${SESSION_EVENTS_CHANNEL}, ${`${sessionId}:${String(seq)}`})`.execute(trx);
  await raiseStoredEvent(trx, tenant, { eventId: id, sessionId, event });
  return { envelope: toEnvelope(row), created: true };
}

/** Events after a cursor, in order. A stream resumes with the last `seq` its client saw. */
export async function listEvents(
  trx: Trx,
  tenant: TenantScope,
  query: { sessionId: string; afterSeq: number; limit?: number },
): Promise<SessionEventEnvelope[]> {
  const rows = await trx
    .selectFrom('events')
    .select(['seq', 'created_at', 'payload'])
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', query.sessionId)
    .where('seq', '>', query.afterSeq)
    .orderBy('seq')
    .limit(query.limit ?? 500)
    .execute();
  return rows.map(toEnvelope);
}

const TIMELINE_BATCH = 1_000;

/**
 * The newest events before a cursor, or of all, oldest first and folded. `limit` counts folded
 * events: streamed text is never split, however many events it came in.
 */
export async function listTimeline(
  trx: Trx,
  tenant: TenantScope,
  query: { sessionId: string; beforeSeq?: number | undefined; limit: number },
): Promise<{ items: SessionEventEnvelope[]; hasMore: boolean }> {
  let folded: SessionEventEnvelope[] = [];
  let before = query.beforeSeq;
  // One more than asked for: only an event that something precedes is known to be whole.
  while (folded.length <= query.limit) {
    let select = trx
      .selectFrom('events')
      .select(['seq', 'created_at', 'payload'])
      .where('organization_id', '=', tenant.organizationId)
      .where('session_id', '=', query.sessionId);
    if (before !== undefined) select = select.where('seq', '<', before);
    const rows = await select.orderBy('seq', 'desc').limit(TIMELINE_BATCH).execute();
    folded = foldEvents([...rows.reverse().map(toEnvelope), ...folded]);
    before = rows[0]?.seq;
    if (rows.length < TIMELINE_BATCH) break;
  }
  return { items: folded.slice(-query.limit), hasMore: folded.length > query.limit };
}

/** The cursor of the newest event, 0 without any. Read it before building a snapshot. */
export async function getLastEventSeq(trx: Trx, tenant: TenantScope, sessionId: string): Promise<number> {
  const row = await trx
    .selectFrom('sessions')
    .select('next_event_seq')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .executeTakeFirstOrThrow();
  return row.next_event_seq - 1;
}

/** The runtime's last stored position in a turn, 0 without any. This is what `turn.ack` reports. */
export async function getLastTurnSeq(trx: Trx, tenant: TenantScope, turnId: string): Promise<number> {
  const row = await trx
    .selectFrom('events')
    .select((eb) => eb.fn.max('turn_seq').as('last'))
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .executeTakeFirstOrThrow();
  return row.last ?? 0;
}

/** Which tool a call of a turn was for. */
export async function getToolRequest(
  trx: Trx,
  tenant: TenantScope,
  { turnId, callId }: { turnId: string; callId: string },
): Promise<{ connector: string; tool: string } | undefined> {
  return trx
    .selectFrom('events')
    .select([
      sql<string>`payload ->> 'connector'`.as('connector'),
      sql<string>`payload ->> 'tool'`.as('tool'),
    ])
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .where('type', '=', 'tool.requested')
    .where(sql<string>`payload ->> 'callId'`, '=', callId)
    .limit(1)
    .executeTakeFirst();
}

/** The tools that turns asked for, as `<connector>/<tool>`, each once and in the order of first use. */
export async function listToolNames(
  trx: Trx,
  tenant: TenantScope,
  turnIds: readonly string[],
): Promise<Map<string, string[]>> {
  const names = new Map<string, string[]>();
  if (turnIds.length === 0) return names;
  const name = sql<string>`(payload ->> 'connector') || '/' || (payload ->> 'tool')`;
  const rows = await trx
    .selectFrom('events')
    .select(['turn_id', name.as('name')])
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', sql<string>`any(${[...new Set(turnIds)]}::uuid[])`)
    .where('type', '=', 'tool.requested')
    .groupBy(['turn_id', name])
    .orderBy((eb) => eb.fn.min('seq'))
    .execute();
  for (const { turn_id: turnId, name } of rows) {
    if (turnId !== null) names.set(turnId, [...(names.get(turnId) ?? []), name]);
  }
  return names;
}
