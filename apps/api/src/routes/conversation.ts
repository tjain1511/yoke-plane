import { ActivityId, AnswerApproval, Id, PageQuery, PostMessage, type TurnView } from '@yoke/contracts';
import {
  answerApproval,
  appendEvent,
  getActivity,
  getApproval,
  getCurrentMachine,
  getTurn,
  InvalidCursorError,
  listMessages,
  listPendingApprovals,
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
      const { decision } = parse(AnswerApproval, call.request.body);
      const existing = await getApproval(trx, ctx, approvalId);
      if (existing?.sessionId !== session.id) throw notFound('approval');
      const answer = await answerApproval(trx, ctx, { approvalId, decision, now });
      if (!answer?.changed) {
        throw new ApiError('approval_not_pending', 'the approval was already answered or has expired', {
          details: { status: existing.approval.status },
        });
      }
      const { approval } = answer.record;

      const turn = await getTurn(trx, ctx, approval.turnId);
      const open = await listPendingApprovals(trx, ctx, session.id);
      const lastOfTurn = !open.some((other) => other.approval.turnId === approval.turnId);
      if (turn?.status === 'awaiting_approval' && lastOfTurn) {
        await moveTurn(trx, ctx, turn, 'approval_resolved', now);
      }
      await appendEvent(trx, ctx, {
        sessionId: session.id,
        event: { v: 1, type: 'approval.resolved', turnId: approval.turnId, approval },
      });
      await touchSession(trx, ctx, session.id, now);
      await appendUserAction(
        trx,
        {
          ...ctx,
          action: 'approval.answer',
          target: { type: 'approval', id: approval.id },
          detail: {
            decision,
            sessionId: session.id,
            turnId: approval.turnId,
            connector: approval.connector,
            tool: approval.tool,
          },
        },
        now,
      );
      await notifyRuntime(call, session.id);
      const waited = now.getTime() - existing.requestedAt.getTime();
      approvalWait.observe({ outcome: approval.status }, Math.max(0, waited) / 1000);
      return approval;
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
