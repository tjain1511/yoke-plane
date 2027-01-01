import {
  ActivityId,
  AnswerApproval,
  Id,
  PageQuery,
  PostMessage,
  type RememberAnswer,
  type TurnView,
} from '@yoke/contracts';
import {
  allowToolForSession,
  answerApproval,
  appendEvent,
  type ApprovalRecord,
  getActivity,
  getApproval,
  getConnectorToolRules,
  getCurrentMachine,
  getTurn,
  InvalidCursorError,
  listMessages,
  listPendingApprovals,
  listSessionConnectors,
  notifyRuntimeControl,
  requestTurnInterrupt,
  saveActivity,
  touchSession,
  type Turn,
} from '@yoke/db';
import { isTurnFinished, requestActivityStop } from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { idempotent } from '../http/idempotency.ts';
import {
  readableSession,
  requirePermission,
  sessionIdOf,
  stayMember,
  type TenantCall,
  type TenantRoutes,
  writableSession,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { approvalWait } from '../metrics.ts';
import { sendMessage } from '../session-start.ts';
import { cancelQueuedTurn, moveTurn } from '../turns.ts';
import { saveToolRule } from './connectors.ts';

const ApprovalParams = z.object({ approvalId: Id });
const TurnParams = z.object({ turnId: Id });
const ActivityParams = TurnParams.extend({ activityId: ActivityId });

function sequenceCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!/^\d{1,15}$/.test(cursor)) throw new InvalidCursorError();
  return Number(cursor);
}

const viewTurn = (turn: Turn): TurnView => {
  const { id, status, model, reasoningEffort, permissionMode, reportedModel } = turn;
  return { id, status, model, reasoningEffort, permissionMode, reportedModel };
};

/** Wakes whoever holds the connection of the session's machine. */
async function notifyRuntime({ trx, ctx }: TenantCall, sessionId: string): Promise<void> {
  const machine = await getCurrentMachine(trx, ctx, sessionId);
  if (machine) await notifyRuntimeControl(trx, ctx, machine.id);
}

/** Makes "allow" count for later calls of the same tool, unless an administrator locked it meanwhile. */
async function rememberAnswer(
  call: TenantCall,
  { sessionId, approval: { tool }, rememberConnectorId }: ApprovalRecord,
  remember: RememberAnswer,
): Promise<void> {
  const { trx, ctx, now } = call;
  if (rememberConnectorId === null) {
    throw new ApiError('validation_failed', 'the answer to this question cannot be remembered');
  }
  const connectorId = rememberConnectorId;
  const connector = (await listSessionConnectors(trx, ctx, sessionId)).find(({ id }) => id === connectorId);
  if (!connector) throw new ApiError('connector_not_allowed', 'the session no longer has the connector');
  const rules = await getConnectorToolRules(trx, ctx, { connectorId, userId: ctx.userId });
  if (connector.policy.locked || rules.connector.get(tool)?.locked) {
    throw new ApiError(
      'not_allowed_by_policy',
      'an administrator locked the rule: allow each call by itself',
    );
  }
  if (remember === 'session') {
    await allowToolForSession(trx, ctx, { sessionId, connectorId, tool, now });
  } else {
    requirePermission(call, 'connector.manage_own', { type: 'connector', id: connectorId });
    await saveToolRule(call, connector, { level: 'user', tool, effect: 'allow', locked: false });
  }
}

const isSameTool = (one: ApprovalRecord, other: ApprovalRecord): boolean =>
  one.rememberConnectorId !== null &&
  one.rememberConnectorId === other.rememberConnectorId &&
  one.approval.tool === other.approval.tool;

/** What follows from an answer: the turn goes on, the stream shows it, and the audit log has it. */
async function settleAnswer(
  { trx, ctx, now }: TenantCall,
  { sessionId, approval, requestedAt }: ApprovalRecord,
  { decision, remember }: AnswerApproval,
): Promise<void> {
  const { id, turnId, connector, tool } = approval;
  const turn = await getTurn(trx, ctx, turnId);
  const open = await listPendingApprovals(trx, ctx, sessionId);
  const lastOfTurn = !open.some((other) => other.approval.turnId === turnId);
  if (turn?.status === 'awaiting_approval' && lastOfTurn) {
    await moveTurn(trx, ctx, turn, 'approval_resolved', now);
  }
  await appendEvent(trx, ctx, { sessionId, event: { v: 1, type: 'approval.resolved', turnId, approval } });
  await appendUserAction(
    trx,
    {
      ...ctx,
      action: 'approval.answer',
      target: { type: 'approval', id },
      detail: { decision, ...(remember && { remember }), sessionId, turnId, connector, tool },
    },
    now,
  );
  approvalWait.observe(
    { outcome: approval.status },
    Math.max(0, now.getTime() - requestedAt.getTime()) / 1000,
  );
}

/** Messages, approvals and interrupts of one session. */
export function registerConversationRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: Pick<ApiDependencies, 'config' | 'attachments'>,
): void {
  app.get(
    '/sessions/:sessionId/messages',
    tenant(async (call) => {
      const { cursor, limit } = parse(PageQuery, call.request.query);
      const session = await readableSession(call, sessionIdOf(call.request));
      const rows = await listMessages(call.trx, call.ctx, {
        sessionId: session.id,
        afterSeq: sequenceCursor(cursor),
        limit: limit + 1,
      });
      const items = rows.slice(0, limit);
      return { items, nextCursor: rows.length > limit ? String(items.at(-1)?.seq) : null };
    }),
  );

  app.post(
    '/sessions/:sessionId/messages',
    tenant(async (call) => {
      await stayMember(call);
      const session = await writableSession(call, sessionIdOf(call.request), 'session.message');
      const input = parse(PostMessage, call.request.body);
      call.reply.code(202);
      return idempotent(call, input, async () => ({
        ...(await sendMessage(call, deps, session, input)),
      }));
    }),
  );

  app.get(
    '/sessions/:sessionId/approvals',
    tenant(async (call) => {
      const session = await readableSession(call, sessionIdOf(call.request));
      const records = await listPendingApprovals(call.trx, call.ctx, session.id);
      return { items: records.map(({ approval }) => approval), nextCursor: null };
    }),
  );

  app.post(
    '/sessions/:sessionId/approvals/:approvalId',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const { approvalId } = parse(ApprovalParams, call.request.params);
      const session = await writableSession(call, sessionIdOf(call.request), 'approval.answer');
      const { decision, remember } = parse(AnswerApproval, call.request.body);
      const existing = await getApproval(trx, ctx, approvalId);
      if (existing?.sessionId !== session.id) throw notFound('approval');
      const answer = await answerApproval(trx, ctx, { approvalId, decision, now });
      if (!answer?.changed) {
        throw new ApiError('approval_not_pending', 'the approval was already answered or has expired', {
          details: { status: existing.approval.status },
        });
      }
      const answered = [answer.record];
      if (remember) {
        await rememberAnswer(call, answer.record, remember);
        // An agent may call a tool several times at once. Those calls wait for the same answer.
        for (const other of await listPendingApprovals(trx, ctx, session.id)) {
          if (!isSameTool(other, answer.record)) continue;
          const also = await answerApproval(trx, ctx, { approvalId: other.approval.id, decision, now });
          if (also?.changed) answered.push(also.record);
        }
      }
      for (const record of answered) await settleAnswer(call, record, { decision, remember });
      await touchSession(trx, ctx, session.id, now);
      await notifyRuntime(call, session.id);
      return answer.record.approval;
    }),
  );

  app.get(
    '/sessions/:sessionId/turns/:turnId',
    tenant(async (call) => {
      const { turnId } = parse(TurnParams, call.request.params);
      const session = await readableSession(call, sessionIdOf(call.request));
      const turn = await getTurn(call.trx, call.ctx, turnId);
      if (turn?.sessionId !== session.id) throw notFound('turn');
      return viewTurn(turn);
    }),
  );

  app.post(
    '/sessions/:sessionId/turns/:turnId/interrupt',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const { turnId } = parse(TurnParams, call.request.params);
      const session = await writableSession(call, sessionIdOf(call.request), 'session.message');
      const turn = await getTurn(trx, ctx, turnId);
      if (turn?.sessionId !== session.id) throw notFound('turn');
      if (isTurnFinished(turn.status)) {
        throw new ApiError('turn_not_running', 'the turn has already ended', {
          details: { status: turn.status },
        });
      }
      let { status } = turn;
      if (status === 'queued') {
        status = await cancelQueuedTurn(trx, ctx, turn, 'user', now);
      } else {
        await requestTurnInterrupt(trx, ctx, { turnId, now });
        await notifyRuntime(call, session.id);
      }
      await appendUserAction(
        trx,
        {
          ...ctx,
          action: 'turn.interrupt',
          target: { type: 'turn', id: turnId },
          detail: { sessionId: session.id },
        },
        now,
      );
      call.reply.code(202);
      return { ...viewTurn(turn), status };
    }),
  );
  // Stops one subagent or command, and not the turn that it belongs to.
  app.post(
    '/sessions/:sessionId/turns/:turnId/activities/:activityId/stop',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const { turnId, activityId } = parse(ActivityParams, call.request.params);
      const session = await writableSession(call, sessionIdOf(call.request), 'session.message');
      const turn = await getTurn(trx, ctx, turnId);
      const current = await getActivity(trx, ctx, { turnId, id: activityId });
      if (turn?.sessionId !== session.id || !current) throw notFound('activity');
      const stopping = requestActivityStop(current);
      call.reply.code(202);
      if (!stopping.ok) {
        if (stopping.error === 'already_stopping') return current;
        const message =
          stopping.error === 'ended' ? 'it has already ended' : 'the harness cannot stop this one by itself';
        throw new ApiError('activity_not_stoppable', message, { details: { reason: stopping.error } });
      }
      const activity = stopping.value;
      await saveActivity(trx, ctx, { sessionId: session.id, activity, now });
      await appendEvent(trx, ctx, {
        sessionId: session.id,
        event: { v: 1, type: 'activity.updated', turnId, activity },
      });
      await notifyRuntime(call, session.id);
      await appendUserAction(
        trx,
        {
          ...ctx,
          action: 'activity.stop',
          target: { type: 'turn', id: turnId },
          detail: { sessionId: session.id, activityId, kind: activity.kind },
        },
        now,
      );
      return activity;
    }),
  );
}
