import type { HarnessAccountMode, TurnChoice, TurnStatus } from '@yoke/contracts';
import { err, isTurnFinished, ok, type Result } from '@yoke/domain';
import { type Selectable, sql } from 'kysely';
import type { Database, TurnTrigger } from '../schema.ts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId, storableText, toJson } from '../values.ts';

export interface Turn extends TurnChoice {
  id: string;
  sessionId: string;
  /** The machine generation it was sent to. Null until then. */
  generation: number | null;
  status: TurnStatus;
  trigger: TurnTrigger;
  error: string | null;
  usage: Record<string, number> | null;
  createdAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
  interruptRequestedAt: Date | null;
  /** Since when its main agent has answered while something in the background still runs. */
  waitingSince: Date | null;
  /** The turn whose agent got its message. Set when it is `joined`. */
  joinedTurnId: string | null;
  /** Since when a person wants its message to be read in the turn that runs. */
  sendNowAt: Date | null;
  /** The runtime was given its message for the turn that runs. */
  joinDeliveredAt: Date | null;
  /** A person wants its main agent to stop, and nothing else. Null again once it has. */
  pauseRequestedAt: Date | null;
  /** Since when its main agent does nothing because of that. */
  stoppedAt: Date | null;
  /** The request that asked for it, which the logs of every service name. */
  requestId: string | null;
  /** The model that the harness says it used. */
  reportedModel: string | null;
  /** The account it was sent with, and how that signed in then. */
  account: { id: string; mode: HarnessAccountMode } | null;
}

const toTurn = (row: Selectable<Database['turns']>): Turn => ({
  id: row.id,
  sessionId: row.session_id,
  generation: row.generation,
  status: row.status,
  trigger: row.trigger,
  error: row.error,
  usage: row.usage,
  createdAt: row.created_at,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  interruptRequestedAt: row.interrupt_requested_at,
  waitingSince: row.waiting_since,
  joinedTurnId: row.joined_turn_id,
  sendNowAt: row.send_now_at,
  joinDeliveredAt: row.join_delivered_at,
  pauseRequestedAt: row.pause_requested_at,
  stoppedAt: row.stopped_at,
  requestId: row.request_id,
  model: row.model,
  reasoningEffort: row.reasoning_effort,
  permissionMode: row.permission_mode,
  reportedModel: row.reported_model,
  account:
    row.harness_account_id && row.account_mode
      ? { id: row.harness_account_id, mode: row.account_mode }
      : null,
});

/** Creates a queued turn. For a user's message use `postMessage`, which also creates the job. */
export async function createTurn(
  trx: Trx,
  tenant: TenantScope,
  input: {
    sessionId: string;
    trigger: TurnTrigger;
    requestId?: string | undefined;
    /** Left out: the harness decides, and asks. */
    uses?: TurnChoice | undefined;
  },
): Promise<Turn> {
  const row = await trx
    .insertInto('turns')
    .values({
      id: newId(),
      organization_id: tenant.organizationId,
      session_id: input.sessionId,
      status: 'queued',
      trigger: input.trigger,
      request_id: input.requestId ?? null,
      model: input.uses?.model ?? null,
      reasoning_effort: input.uses?.reasoningEffort ?? null,
      permission_mode: input.uses?.permissionMode ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return toTurn(row);
}

export async function getTurn(trx: Trx, tenant: TenantScope, turnId: string): Promise<Turn | undefined> {
  const row = await trx
    .selectFrom('turns')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', turnId)
    .executeTakeFirst();
  return row && toTurn(row);
}

/** Queued and active turns, oldest first. */
export async function listUnfinishedTurns(trx: Trx, tenant: TenantScope, sessionId: string): Promise<Turn[]> {
  const rows = await trx
    .selectFrom('turns')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('status', 'in', ['queued', 'dispatched', 'running', 'awaiting_approval'])
    .orderBy('id')
    .execute();
  return rows.map(toTurn);
}

/**
 * Persists a status computed by `nextTurnStatus`. Fails when the turn is no longer in `from`.
 * Leaving the queue records the start, and a final status records the end.
 */
export async function setTurnStatus(
  trx: Trx,
  tenant: TenantScope,
  change: {
    turnId: string;
    from: TurnStatus;
    to: TurnStatus;
    now: Date;
    generation?: number;
    error?: string;
    usage?: Record<string, number>;
    /** For `joined`. */
    joinedTurnId?: string;
  },
): Promise<Result<Turn, 'stale_status'>> {
  const row = await trx
    .updateTable('turns')
    .set({
      status: change.to,
      generation: change.generation,
      error: change.error === undefined ? undefined : storableText(change.error),
      usage: change.usage && toJson(change.usage),
      joined_turn_id: change.joinedTurnId,
      ...(isTurnFinished(change.to)
        ? { ended_at: change.now }
        : { started_at: sql<Date>`coalesce(started_at, ${change.now})` }),
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', change.turnId)
    .where('status', '=', change.from)
    .returningAll()
    .executeTakeFirst();
  return row ? ok(toTurn(row)) : err('stale_status');
}

/** Records the account that a turn is sent with, which decides whether its tokens cost money. */
export async function setTurnAccount(
  trx: Trx,
  tenant: TenantScope,
  { turnId, account }: { turnId: string; account: Turn['account'] },
): Promise<void> {
  await trx
    .updateTable('turns')
    .set({ harness_account_id: account?.id ?? null, account_mode: account?.mode ?? null })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', turnId)
    .execute();
}

/** Records which model answers a turn, as its harness reports it. The last report counts. */
export async function setReportedModel(
  trx: Trx,
  tenant: TenantScope,
  { turnId, model }: { turnId: string; model: string },
): Promise<void> {
  await trx
    .updateTable('turns')
    .set({ reported_model: storableText(model) })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', turnId)
    .execute();
}

/** Records whether the main agent of a turn waits for what it left running, and whether a person stopped it. */
export async function setTurnWaiting(
  trx: Trx,
  tenant: TenantScope,
  { turnId, waitingSince, stopped }: { turnId: string; waitingSince: Date | null; stopped: boolean },
): Promise<void> {
  await trx
    .updateTable('turns')
    .set({
      waiting_since: waitingSince,
      stopped_at: stopped ? waitingSince : null,
      // Nothing is left to stop.
      ...(waitingSince && { pause_requested_at: null }),
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', turnId)
    .execute();
}

/** Records that a user wants an active turn to stop. The runtime ends it; its status changes then. */
export async function requestTurnInterrupt(
  trx: Trx,
  tenant: TenantScope,
  { turnId, now }: { turnId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('turns')
    .set({ interrupt_requested_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', turnId)
    .where('interrupt_requested_at', 'is', null)
    .execute();
}

/**
 * Active turns on a machine generation whose interrupt the runtime has not been sent. After a
 * reconnect pass `redeliver`, because what was sent on the old connection may have been lost.
 */
export async function listDueInterrupts(
  trx: Trx,
  tenant: TenantScope,
  query: { sessionId: string; generation: number; redeliver: boolean },
): Promise<string[]> {
  const rows = await trx
    .selectFrom('turns')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', query.sessionId)
    .where('generation', '=', query.generation)
    .where('status', 'in', ['dispatched', 'running', 'awaiting_approval'])
    .where('interrupt_requested_at', 'is not', null)
    .$if(!query.redeliver, (qb) => qb.where('interrupt_delivered_at', 'is', null))
    .orderBy('id')
    .execute();
  return rows.map(({ id }) => id);
}

export async function markInterruptDelivered(
  trx: Trx,
  tenant: TenantScope,
  { turnId, now }: { turnId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('turns')
    .set({ interrupt_delivered_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', turnId)
    .execute();
}

/** The machine generations that were sent a turn of this session, not counting `exceptTurnId`. */
export async function listTurnGenerations(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, exceptTurnId }: { sessionId: string; exceptTurnId: string },
): Promise<number[]> {
  const rows = await trx
    .selectFrom('turns')
    .select('generation')
    .distinct()
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('id', '!=', exceptTurnId)
    .where('generation', 'is not', null)
    .execute();
  return rows.flatMap(({ generation }) => (generation === null ? [] : [generation]));
}

/** Records that a person wants the main agent of an active turn to stop, and everything else to go on. */
export async function requestTurnPause(
  trx: Trx,
  tenant: TenantScope,
  { turnId, now }: { turnId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('turns')
    .set({ pause_requested_at: now, pause_delivered_at: null })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', turnId)
    .where('pause_requested_at', 'is', null)
    .execute();
}

/** Like `listDueInterrupts`, for main agents that are to stop alone. */
export async function listDuePauses(
  trx: Trx,
  tenant: TenantScope,
  query: { sessionId: string; generation: number; redeliver: boolean },
): Promise<string[]> {
  const rows = await trx
    .selectFrom('turns')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', query.sessionId)
    .where('generation', '=', query.generation)
    .where('status', 'in', ['dispatched', 'running', 'awaiting_approval'])
    .where('pause_requested_at', 'is not', null)
    .$if(!query.redeliver, (qb) => qb.where('pause_delivered_at', 'is', null))
    .orderBy('id')
    .execute();
  return rows.map(({ id }) => id);
}

export async function markPauseDelivered(
  trx: Trx,
  tenant: TenantScope,
  { turnId, now }: { turnId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('turns')
    .set({ pause_delivered_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', turnId)
    .execute();
}

/** Records that the message of a queued turn is to be read in the turn that runs. */
export async function hurryTurn(
  trx: Trx,
  tenant: TenantScope,
  { turnId, now }: { turnId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('turns')
    .set({ send_now_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', turnId)
    .where('status', '=', 'queued')
    .execute();
}

/** What the main agent of a turn uses since the last message that it was given there. Undefined: none was. */
export async function getJoinedChoice(
  trx: Trx,
  tenant: TenantScope,
  turnId: string,
): Promise<TurnChoice | undefined> {
  const row = await trx
    .selectFrom('turns')
    .select(['model', 'reasoning_effort', 'permission_mode'])
    .where('organization_id', '=', tenant.organizationId)
    .where('joined_turn_id', '=', turnId)
    .orderBy('ended_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  return (
    row && {
      model: row.model,
      reasoningEffort: row.reasoning_effort,
      permissionMode: row.permission_mode,
    }
  );
}

export async function markJoinDelivered(
  trx: Trx,
  tenant: TenantScope,
  { turnId, now }: { turnId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('turns')
    .set({ join_delivered_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', turnId)
    .execute();
}
