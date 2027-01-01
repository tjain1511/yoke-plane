import type { AgentQuestion, AnswerApproval, Approval } from '@yoke/contracts';
import { type Selectable, sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database } from '../schema.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { isoOrNull, newId, toJson } from '../values.ts';

/** `approval` is what clients see. The rest routes the answer back to whoever asked. */
export interface ApprovalRecord {
  approval: Approval;
  sessionId: string;
  harnessApprovalId: string | null;
  answeredBy: string | null;
  /** The connector whose tool an answer may be remembered for. */
  rememberConnectorId: string | null;
  requestedAt: Date;
}

const toRecord = (row: Selectable<Database['approvals']>): ApprovalRecord => ({
  approval: {
    id: row.id,
    turnId: row.turn_id,
    source: row.source,
    callId: row.call_id,
    ...(row.activity_id !== null && { activityId: row.activity_id }),
    connector: row.connector,
    tool: row.tool,
    arguments: row.arguments,
    ...(row.questions && { questions: row.questions }),
    ...(row.answers && { answers: row.answers }),
    status: row.status,
    expiresAt: row.expires_at.toISOString(),
    answeredAt: isoOrNull(row.answered_at),
    ...(row.remember_connector_id !== null && { rememberable: true }),
  },
  sessionId: row.session_id,
  harnessApprovalId: row.harness_approval_id,
  answeredBy: row.answered_by,
  rememberConnectorId: row.remember_connector_id,
  requestedAt: row.created_at,
});

export interface NewApproval {
  sessionId: string;
  turnId: string;
  callId: string;
  harnessApprovalId?: string;
  activityId?: string | undefined;
  source: Approval['source'];
  connector: string;
  tool: string;
  arguments: unknown;
  /** The harness wants answers, and no permission. */
  questions?: AgentQuestion[] | undefined;
  expiresAt: Date;
  /** Set when the answer may be remembered for the tool of this connector. */
  rememberConnectorId?: string | undefined;
}

/** Asks once per call: a repeat returns the approval that exists, whatever its status. */
export async function createApproval(
  trx: Trx,
  tenant: TenantScope,
  input: NewApproval,
): Promise<{ record: ApprovalRecord; created: boolean }> {
  const row = await trx
    .insertInto('approvals')
    .values({
      id: newId(),
      organization_id: tenant.organizationId,
      session_id: input.sessionId,
      turn_id: input.turnId,
      call_id: input.callId,
      harness_approval_id: input.harnessApprovalId ?? null,
      activity_id: input.activityId ?? null,
      source: input.source,
      connector: input.connector,
      tool: input.tool,
      arguments: toJson(input.arguments),
      questions: input.questions ? toJson(input.questions) : null,
      status: 'pending',
      expires_at: input.expiresAt,
      remember_connector_id: input.rememberConnectorId ?? null,
    })
    .onConflict((conflict) => conflict.columns(['turn_id', 'source', 'call_id']).doNothing())
    .returningAll()
    .executeTakeFirst();
  if (row) return { record: toRecord(row), created: true };
  const existing = await trx
    .selectFrom('approvals')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', input.turnId)
    .where('source', '=', input.source)
    .where('call_id', '=', input.callId)
    .executeTakeFirstOrThrow();
  return { record: toRecord(existing), created: false };
}

export async function getApproval(
  trx: Trx,
  tenant: TenantScope,
  approvalId: string,
): Promise<ApprovalRecord | undefined> {
  const row = await trx
    .selectFrom('approvals')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', approvalId)
    .executeTakeFirst();
  return row && toRecord(row);
}

/** Oldest first. */
export async function listPendingApprovals(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<ApprovalRecord[]> {
  const rows = await trx
    .selectFrom('approvals')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('status', '=', 'pending')
    .orderBy('id')
    .execute();
  return rows.map(toRecord);
}

/**
 * Records the acting user's answer if the approval is still pending and in time. `changed` is false
 * otherwise, with the approval as it is. Undefined when it does not exist.
 */
export async function answerApproval(
  trx: Trx,
  ctx: TenantContext,
  input: AnswerApproval & { approvalId: string; now: Date },
): Promise<{ record: ApprovalRecord; changed: boolean } | undefined> {
  const row = await trx
    .updateTable('approvals')
    .set({
      status: input.decision === 'allow' ? 'allowed' : 'denied',
      answered_by: ctx.userId,
      answers: input.answers ? toJson(input.answers) : null,
      answered_at: input.now,
    })
    .where('organization_id', '=', ctx.organizationId)
    .where('id', '=', input.approvalId)
    .where('status', '=', 'pending')
    .where('expires_at', '>', input.now)
    .returningAll()
    .executeTakeFirst();
  if (row) return { record: toRecord(row), changed: true };
  const record = await getApproval(trx, ctx, input.approvalId);
  return record && { record, changed: false };
}

/**
 * Answers a harness still waits for: decided or expired approvals of unfinished turns on a machine
 * generation. After a reconnect pass `redeliver`, because what was sent before may have been lost.
 */
export async function listDueApprovalAnswers(
  trx: Trx,
  tenant: TenantScope,
  query: { sessionId: string; generation: number; redeliver: boolean },
): Promise<ApprovalRecord[]> {
  const rows = await trx
    .selectFrom('approvals')
    .innerJoin('turns', 'turns.id', 'approvals.turn_id')
    .selectAll('approvals')
    .where('approvals.organization_id', '=', tenant.organizationId)
    .where('approvals.session_id', '=', query.sessionId)
    .where('approvals.source', '=', 'harness')
    .where('approvals.status', '!=', 'pending')
    .where('turns.generation', '=', query.generation)
    .where('turns.status', 'in', ['dispatched', 'running', 'awaiting_approval'])
    .$if(!query.redeliver, (qb) => qb.where('approvals.delivered_at', 'is', null))
    .orderBy('approvals.id')
    .execute();
  return rows.map(toRecord);
}

export async function markApprovalDelivered(
  trx: Trx,
  tenant: TenantScope,
  { approvalId, now }: { approvalId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('approvals')
    .set({ delivered_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', approvalId)
    .execute();
}

/**
 * Closes the open questions of a turn that ended, or of one activity in it, so nobody answers them any more.
 * `null`: those of its main agent.
 */
export async function expireTurnApprovals(
  trx: Trx,
  tenant: TenantScope,
  turnId: string,
  activityId?: string | null,
): Promise<ApprovalRecord[]> {
  const rows = await trx
    .updateTable('approvals')
    .set({ status: 'expired' })
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .where('status', '=', 'pending')
    .$if(activityId !== undefined, (qb) =>
      qb.where('activity_id', 'is not distinct from', activityId ?? null),
    )
    .returningAll()
    .execute();
  return rows.map(toRecord);
}

/** Closes one open question that nobody waits for any more. Undefined when it is no longer pending. */
export async function expireApproval(
  trx: Trx,
  tenant: TenantScope,
  approvalId: string,
): Promise<ApprovalRecord | undefined> {
  const row = await trx
    .updateTable('approvals')
    .set({ status: 'expired' })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', approvalId)
    .where('status', '=', 'pending')
    .returningAll()
    .executeTakeFirst();
  return row && toRecord(row);
}

/** Expires this organization's overdue approvals and returns them. They count as denied. */
export async function expireOverdueApprovals(
  trx: Trx,
  tenant: TenantScope,
  now: Date,
): Promise<ApprovalRecord[]> {
  const rows = await trx
    .updateTable('approvals')
    .set({ status: 'expired' })
    .where('organization_id', '=', tenant.organizationId)
    .where('status', '=', 'pending')
    .where('expires_at', '<=', now)
    .returningAll()
    .execute();
  return rows.map(toRecord);
}

/** Cross-tenant, for the clock loop: finds the tenants in which to call `expireOverdueApprovals`. */
export async function listOverdueApprovals(
  db: Db,
  { now, limit = 100 }: { now: Date; limit?: number },
): Promise<{ id: string; organizationId: string; sessionId: string }[]> {
  const { rows } = await sql<{ id: string; organizationId: string; sessionId: string }>`
    select id, organization_id as "organizationId", session_id as "sessionId"
    from approvals_overdue(${now}, ${limit})`.execute(db);
  return rows;
}
