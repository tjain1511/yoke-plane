import {
  type Activity,
  ActivityId,
  compactCommand,
  Id,
  PostActivityMessage,
  type Session,
  type TurnStatus,
  type TurnView,
} from '@yoke/contracts';
import {
  appendEvent,
  createActivityMessage,
  expireTurnApprovals,
  getActivity,
  getCurrentMachine,
  getJoinedChoice,
  getTurn,
  getTurnInput,
  hurryTurn,
  listPendingApprovals,
  listRunningActivities,
  listUnfinishedTurns,
  notifyRuntimeControl,
  requestTurnPause,
  saveActivity,
  touchSession,
  type Turn,
} from '@yoke/db';
import { isSameChoice, isTurnActive, requestActivityStop, takeOverActivity } from '@yoke/domain';
import { getHarnessAdapter } from '@yoke/harness-adapters';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { sessionIdOf, type TenantCall, type TenantRoutes, writableSession } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { moveTurn } from '../turns.ts';

const TurnParams = z.object({ turnId: Id });
const ActivityParams = TurnParams.extend({ activityId: ActivityId });

export const viewTurn = (turn: Turn): TurnView => {
  const { id, status, model, reasoningEffort, permissionMode, reportedModel, joinedTurnId } = turn;
  return {
    ...{ id, status, model, reasoningEffort, permissionMode, reportedModel },
    ...(joinedTurnId !== null && { joinedTurnId }),
  };
};

/** Wakes whoever holds the connection of the session's machine. */
export async function notifyRuntime({ trx, ctx }: TenantCall, sessionId: string): Promise<void> {
  const machine = await getCurrentMachine(trx, ctx, sessionId);
  if (machine) await notifyRuntimeControl(trx, ctx, machine.id);
}

const supportOf = ({ harness }: Session) => getHarnessAdapter(harness).capabilities().background;

/** Stops the main agent of an active turn, and nothing that it started. */
export async function pauseTurn(call: TenantCall, session: Session, turn: Turn): Promise<TurnStatus> {
  const { trx, ctx, now } = call;
  if (!supportOf(session).keepsBackground) {
    throw new ApiError('conflict', 'this harness can only stop the whole turn', {
      details: { reason: 'keeps_no_background' },
    });
  }
  // What it asks is not wanted any more. The harness is told so, before it is told to stop.
  for (const { approval } of await expireTurnApprovals(trx, ctx, turn.id, null)) {
    await appendEvent(trx, ctx, {
      sessionId: session.id,
      event: { v: 1, type: 'approval.resolved', turnId: turn.id, approval },
    });
  }
  const open = await listPendingApprovals(trx, ctx, session.id);
  const isAsking = open.some(({ approval }) => approval.turnId === turn.id);
  const status =
    turn.status === 'awaiting_approval' && !isAsking
      ? await moveTurn(trx, ctx, turn, 'approval_resolved', now)
      : turn.status;
  // One that waits has nothing to stop.
  if (turn.waitingSince === null) await requestTurnPause(trx, ctx, { turnId: turn.id, now });
  await notifyRuntime(call, session.id);
  return status;
}

/** Stops, messages and take-over of what runs next to the main agent (ADR 0051). */
export function registerBackgroundControlRoutes(app: FastifyInstance, tenant: TenantRoutes): void {
  /** The turn of a session in which the caller may act. */
  const turnOf = async (call: TenantCall, turnId: string) => {
    const session = await writableSession(call, sessionIdOf(call.request), 'session.message');
    const turn = await getTurn(call.trx, call.ctx, turnId);
    if (turn?.sessionId !== session.id) throw notFound('turn');
    return { session, turn };
  };
  const update = async ({ trx, ctx, now }: TenantCall, sessionId: string, activity: Activity) => {
    await saveActivity(trx, ctx, { sessionId, activity, now });
    await appendEvent(trx, ctx, {
      sessionId,
      event: { v: 1, type: 'activity.updated', turnId: activity.turnId, activity },
    });
  };
  const audit = (
    { trx, ctx, now }: TenantCall,
    action: string,
    turnId: string,
    detail: Record<string, unknown>,
  ) => appendUserAction(trx, { ...ctx, action, target: { type: 'turn', id: turnId }, detail }, now);

  // Stops one subagent or command, and not the turn that it belongs to.
  app.post(
    '/sessions/:sessionId/turns/:turnId/activities/:activityId/stop',
    tenant(async (call) => {
      const { turnId, activityId } = parse(ActivityParams, call.request.params);
      const session = await writableSession(call, sessionIdOf(call.request), 'session.message');
      const turn = await getTurn(call.trx, call.ctx, turnId);
      const current = await getActivity(call.trx, call.ctx, { turnId, id: activityId });
      if (turn?.sessionId !== session.id || !current) throw notFound('activity');
      const stopping = requestActivityStop(current);
      call.reply.code(202);
      if (!stopping.ok) {
        if (stopping.error === 'already_stopping') return current;
        const message =
          stopping.error === 'ended' ? 'it has already ended' : 'the harness cannot stop this one by itself';
        throw new ApiError('activity_not_stoppable', message, { details: { reason: stopping.error } });
      }
      await update(call, session.id, stopping.value);
      await notifyRuntime(call, session.id);
      await audit(call, 'activity.stop', turnId, {
        ...{ sessionId: session.id, activityId, kind: current.kind },
      });
      return stopping.value;
    }),
  );

  // Everything that can be stopped next to the main agent, which goes on.
  app.post(
    '/sessions/:sessionId/turns/:turnId/activities/stop',
    tenant(async (call) => {
      const { turnId } = parse(TurnParams, call.request.params);
      const { session } = await turnOf(call, turnId);
      const items: Activity[] = [];
      for (const activity of await listRunningActivities(call.trx, call.ctx, turnId)) {
        const stopping = requestActivityStop(activity);
        if (!stopping.ok) continue;
        await update(call, session.id, stopping.value);
        items.push(stopping.value);
      }
      call.reply.code(202);
      if (items.length > 0) {
        await notifyRuntime(call, session.id);
        const activityIds = items.map(({ id }) => id);
        await audit(call, 'activity.stop_all', turnId, { sessionId: session.id, activityIds });
      }
      return { items, nextCursor: null };
    }),
  );

  // Takes one agent over: what the person writes goes to it, and not to the main agent.
  app.post(
    '/sessions/:sessionId/turns/:turnId/activities/:activityId/messages',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const { turnId, activityId } = parse(ActivityParams, call.request.params);
      const { body } = parse(PostActivityMessage, call.request.body);
      const { session } = await turnOf(call, turnId);
      const current = await getActivity(trx, ctx, { turnId, id: activityId });
      if (!current) throw notFound('activity');
      const taken = takeOverActivity(current);
      if (!taken.ok) {
        const message =
          taken.error === 'ended' ? 'it has already ended' : 'this harness does not let people write to it';
        throw new ApiError('conflict', message, { details: { reason: taken.error } });
      }
      if (!current.takenOver) await update(call, session.id, taken.value);
      await createActivityMessage(trx, ctx, { sessionId: session.id, turnId, activityId, body, now });
      await appendEvent(trx, ctx, {
        sessionId: session.id,
        event: { v: 1, type: 'activity.message', turnId, activityId, text: body, from: 'person' },
      });
      await touchSession(trx, ctx, session.id, now);
      await notifyRuntime(call, session.id);
      await audit(call, 'activity.message', turnId, { sessionId: session.id, activityId });
      call.reply.code(202);
      return taken.value;
    }),
  );

  // The agent reads a message that waits after the step that it is at, and not when it is done.
  app.post(
    '/sessions/:sessionId/turns/:turnId/send-now',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const { turnId } = parse(TurnParams, call.request.params);
      const { session, turn } = await turnOf(call, turnId);
      if (turn.status !== 'queued') {
        throw new ApiError('turn_not_running', 'the message does not wait any more', {
          details: { status: turn.status },
        });
      }
      const active = (await listUnfinishedTurns(trx, ctx, session.id)).find((one) =>
        isTurnActive(one.status),
      );
      if (active) {
        const choice = (await getJoinedChoice(trx, ctx, active.id)) ?? active;
        const input = await getTurnInput(trx, ctx, turnId);
        const reason = !supportOf(session).messages
          ? 'takes_no_messages'
          : input && compactCommand(input.body)
            ? 'own_turn'
            : active.waitingSince === null && !isSameChoice(turn, choice)
              ? 'other_choice'
              : undefined;
        if (reason) {
          throw new ApiError('conflict', 'this message has to wait until the agent is done', {
            details: { reason },
          });
        }
      }
      call.reply.code(202);
      if (turn.sendNowAt !== null) return viewTurn(turn);
      await hurryTurn(trx, ctx, { turnId, now });
      await appendEvent(trx, ctx, { sessionId: session.id, event: { v: 1, type: 'turn.hurried', turnId } });
      await notifyRuntime(call, session.id);
      return viewTurn(turn);
    }),
  );
}
