import { AnswerApproval, type Approval, Id, InterruptTurn, PageQuery, PostMessage } from '@yoke/contracts';
import {
  answerApproval,
  appendEvent,
  getApproval,
  getTurn,
  InvalidCursorError,
  listMessages,
  listPendingApprovals,
  requestTurnInterrupt,
  touchSession,
} from '@yoke/db';
import { isTurnFinished } from '@yoke/domain';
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
  type TenantRoutes,
  writableSession,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { approvalWait } from '../metrics.ts';
import { sendMessage } from '../session-start.ts';
import { cancelQueuedTurn, moveTurn } from '../turns.ts';
import { notifyRuntime, pauseTurn, viewTurn } from './background-control.ts';

const ApprovalParams = z.object({ approvalId: Id });
const TurnParams = z.object({ turnId: Id });

function sequenceCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!/^\d{1,15}$/.test(cursor)) throw new InvalidCursorError();
  return Number(cursor);
}

/** An answer has to fit what was asked. */
function checkAnswers({ questions }: Approval, { decision, answers }: AnswerApproval): void {
  const refuse = (message: string) => new ApiError('validation_failed', message);
  if (!questions) {
    if (answers) throw refuse('the agent asked for a permission, and not for answers');
    return;
  }
  if (decision === 'deny') return;
  const given = Object.entries(answers ?? {}).filter(([, chosen]) => chosen.length > 0);
  if (given.length === 0) throw refuse('answer at least one of the questions');
  for (const [id, chosen] of given) {
    const question = questions.find((one) => one.id === id);
    if (!question) throw refuse(`there is no question "${id}"`);
    if (!question.multiple && chosen.length > 1) throw refuse(`question "${id}" takes one answer`);
  }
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
      const given = parse(AnswerApproval, call.request.body);
      const { decision } = given;
      const existing = await getApproval(trx, ctx, approvalId);
      if (existing?.sessionId !== session.id) throw notFound('approval');
      checkAnswers(existing.approval, given);
      const answer = await answerApproval(trx, ctx, { approvalId, ...given, now });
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
      const { keepBackground } = parse(InterruptTurn, call.request.body ?? {});
      let { status } = turn;
      if (status === 'queued') {
        if (turn.joinDeliveredAt !== null) {
          throw new ApiError('turn_not_running', 'the agent already has this message', {
            details: { status },
          });
        }
        status = await cancelQueuedTurn(trx, ctx, turn, 'user', now);
      } else if (keepBackground) {
        status = await pauseTurn(call, session, turn);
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
          detail: { sessionId: session.id, ...(keepBackground && { keepBackground }) },
        },
        now,
      );
      call.reply.code(202);
      return { ...viewTurn(turn), status };
    }),
  );
}
