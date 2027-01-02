import type { CoolingReason, RuntimeFrame, Session, StoredSessionEvent, TurnStatus } from '@yoke/contracts';
import {
  appendAudit,
  appendEvent,
  appendMessage,
  createApproval,
  type Db,
  endTurnActivities,
  expireTurnApprovals,
  getActivity,
  getLastTurnSeq,
  getMessage,
  getSession,
  getTurn,
  listPendingApprovals,
  lockSession,
  recordAccountLimits,
  recordAccountUse,
  recordLimitHit,
  recordTurnCost,
  type RuntimeBinding,
  saveActivity,
  saveActivityProgress,
  setReportedModel,
  setTurnWaiting,
  touchSession,
  type Trx,
  type Turn,
  updateMachine,
  withTenant,
} from '@yoke/db';
import {
  classifyAccountFailure,
  countsAsActivity,
  heldSetting,
  isTurnFinished,
  nextActivity,
  type TurnEvent,
} from '@yoke/domain';
import { warnOfBudgets } from '../cost-budgets.ts';
import { recordPackages } from '../availability.ts';
import { recordRepository, settleRepositories } from '../git-repositories.ts';
import { auditHarnessCall, connectorOfCall, recordHarnessConnectors } from '../harness-connectors.ts';
import { recordMachineServers } from '../machine-servers.ts';
import { turnDuration } from '../metrics.ts';
import { moveTurn } from '../turns.ts';
import { markRuntimeConnected } from './machine-status.ts';
import { translate, type Translation } from './translate.ts';

type TurnEventFrame = Extract<RuntimeFrame, { type: 'turn.event' }>;

export type IngestResult =
  /**
   * Everything up to `throughSeq` is dealt with, and the runtime may forget it. `dispatch` says that
   * another turn may be due.
   */
  | { status: 'ok'; throughSeq: number; dispatch: boolean }
  /** Frames are missing before this one. Nothing was stored; they must be sent again in order. */
  | { status: 'gap'; throughSeq: number }
  /** The turn was never sent to this machine, or its session was deleted. */
  | { status: 'foreign' };

/**
 * Stores one event of a turn and everything it causes in one transaction, exactly once per
 * (turn, seq). Each harness event becomes exactly one stored event at its position, so the last
 * stored position is also the highest contiguous one.
 */
export async function ingestTurnEvent(
  db: Db,
  binding: RuntimeBinding,
  { turnId, seq, event }: TurnEventFrame,
  now: Date,
): Promise<IngestResult> {
  // Counted once it is stored.
  let ended: { harness: string; outcome: string; seconds: number } | undefined;
  const result = await withTenant(db, binding, async (trx): Promise<IngestResult> => {
    const { sessionId } = binding;
    // Nobody wants to know any more what happens in a session that was deleted.
    if (!(await lockSession(trx, binding, sessionId))) return { status: 'foreign' };
    const turn = await getTurn(trx, binding, turnId);
    if (turn?.sessionId !== sessionId || turn.generation !== binding.generation) return { status: 'foreign' };
    const { connected } = await markRuntimeConnected(trx, binding, now);
    await updateMachine(trx, binding, binding.machineId, { lastHeartbeatAt: now });
    const last = await getLastTurnSeq(trx, binding, turnId);
    if (seq <= last) return { status: 'ok', throughSeq: last, dispatch: connected };
    // The platform already ended the turn, for example because it gave the machine up.
    if (isTurnFinished(turn.status)) return { status: 'ok', throughSeq: seq, dispatch: connected };
    if (seq > last + 1) return { status: 'gap', throughSeq: last };

    let payer: Pick<Session, 'projectId' | 'ownerUserId'> | undefined;
    const { interruptRequestedAt, pauseRequestedAt, stoppedAt } = turn;
    const byUser = [interruptRequestedAt, pauseRequestedAt, stoppedAt].some((at) => at !== null);
    const translation = translate(turnId, event, byUser);
    let status: TurnStatus = turn.status;
    const move = async (turnEvent: TurnEvent, extra?: Parameters<typeof moveTurn>[5]) => {
      status = await moveTurn(trx, binding, { id: turnId, status }, turnEvent, now, extra);
    };

    if (status === 'dispatched') {
      await move('first_event');
      const { model, reasoningEffort, permissionMode } = turn;
      const uses = { model, reasoningEffort, permissionMode };
      const event = { v: 1, type: 'turn.started', turnId, ...uses } as const;
      await appendEvent(trx, binding, { sessionId, event });
    }
    const endedActivity =
      translation.kind === 'activity' && translation.event.type === 'activity.ended'
        ? translation.event.activityId
        : undefined;
    if (translation.kind === 'end' || endedActivity !== undefined) {
      for (const { approval } of await expireTurnApprovals(trx, binding, turnId, endedActivity)) {
        const resolved = { v: 1, type: 'approval.resolved', turnId, approval } as const;
        await appendEvent(trx, binding, { sessionId, event: resolved });
      }
    }
    if (translation.kind === 'end') {
      const over = { by: 'harness', outcome: translation.outcome } as const;
      await endTurnActivities(trx, binding, { sessionId, turnId, over, now });
    }
    // The harness went on, so its questions were settled, for example by expiring.
    if (status === 'awaiting_approval' && translation.kind !== 'approval') {
      const open = await listPendingApprovals(trx, binding, sessionId);
      if (!open.some(({ approval }) => approval.turnId === turnId)) await move('approval_resolved');
    }
    if (translation.kind === 'approval') await move('approval_required');
    if (translation.kind === 'end') {
      const { outcome, error, usage } = translation;
      await move(outcome, { ...(error !== undefined && { error }), ...(usage && { usage }) });
      await touchSession(trx, binding, sessionId, now);
      await settleRepositories(trx, binding, sessionId, now);
      const { harness, projectId, ownerUserId } = await requireSession(trx, binding);
      const seconds = Math.max(0, now.getTime() - (turn.startedAt ?? now).getTime()) / 1000;
      ended = { harness, outcome, seconds };
      const cost = await recordTurnCost(trx, binding, { turn, reported: translation.modelUsage, now });
      if (cost) translation.event = { ...translation.event, cost };
      if (cost?.billed) payer = { projectId, ownerUserId };
      if (translation.limit && turn.account?.mode === 'subscription_stored') {
        const { limit } = translation;
        await recordLimitHit(trx, binding, { accountId: turn.account.id, turnId, now, limit });
      }
      if (outcome !== 'interrupted') {
        const failure = translation.limit ? 'rate_limit' : classifyAccountFailure(error ?? '');
        const resetsAt = translation.limit?.resetsAt ? new Date(translation.limit.resetsAt) : null;
        const said = outcome === 'completed' ? 'worked' : failure;
        await recordLogin(trx, binding, said, { resetsAt, now });
      }
    }

    await appendEvent(trx, binding, {
      sessionId,
      event: await store(trx, binding, turn, translation, now),
      source: { turnId, turnSeq: seq },
    });
    if (payer) await warnOfBudgets(trx, binding, { ...payer, turn, now });
    // A message that waited can go to the agent now.
    const isFree = translation.kind === 'state' && translation.state === 'waiting';
    return { status: 'ok', throughSeq: seq, dispatch: connected || isFree || translation.kind === 'end' };
  });
  if (ended) turnDuration.observe({ harness: ended.harness, outcome: ended.outcome }, ended.seconds);
  return result;
}

/** Lets a shared account rest when its login or its limit was the problem of the turn. */
async function recordLogin(
  trx: Trx,
  { organizationId, sessionId }: RuntimeBinding,
  outcome: CoolingReason | 'worked' | null,
  { resetsAt, now }: { resetsAt: Date | null; now: Date },
): Promise<void> {
  // Any other failure says nothing about the account, good or bad.
  if (outcome === null) return;
  const failure = outcome === 'worked' ? null : outcome;
  const resting = await recordAccountUse(trx, { organizationId }, { sessionId, failure, resetsAt, now });
  if (!resting) return;
  await appendAudit(
    trx,
    { organizationId },
    {
      at: now,
      actorUserId: null,
      actorKind: 'system',
      action: 'harness_account.cooling',
      targetType: 'harness_account',
      targetId: resting.accountId,
      outcome: 'ok',
      detail: {
        sessionId,
        reason: failure,
        failures: resting.failures,
        until: resting.coolingUntil.toISOString(),
        resetsAt: resetsAt?.toISOString() ?? null,
      },
    },
  );
}

async function requireSession(trx: Trx, binding: RuntimeBinding): Promise<Session> {
  const session = await getSession(trx, binding, binding.sessionId);
  if (!session) throw new Error('a connected runtime has no session');
  return session;
}

/** Saves what a translation needs saved, and returns the event to show for it. */
async function store(
  trx: Trx,
  binding: RuntimeBinding,
  { id: turnId, account, waitingSince, stoppedAt }: Turn,
  translation: Translation,
  now: Date,
): Promise<StoredSessionEvent> {
  const { sessionId } = binding;
  const state = (is: 'working' | 'waiting', stopped: boolean): StoredSessionEvent => ({
    ...{ v: 1, type: 'agent.state', turnId, state: is },
    ...(stopped && { stopped }),
  });
  // Says nothing new. Every harness event is one stored event, and refusing one would make the runtime send it
  // again for ever.
  const unchanged = () => state(waitingSince ? 'waiting' : 'working', stoppedAt !== null);
  switch (translation.kind) {
    case 'relay':
      if (translation.event.type === 'tool.completed') {
        const session = await requireSession(trx, binding);
        await auditHarnessCall(trx, binding, session, { turnId, result: translation.event, now });
      }
      return translation.event;
    case 'end':
      return translation.event;
    case 'harness_session': {
      const { harnessSessionId: harnessSessionRef } = translation;
      await updateMachine(trx, binding, binding.machineId, { harnessSessionRef });
      return { v: 1, type: 'session.updated', session: await requireSession(trx, binding) };
    }
    case 'model': {
      const { model } = translation;
      await setReportedModel(trx, binding, { turnId, model });
      return { v: 1, type: 'turn.model', turnId, reportedModel: model };
    }
    case 'limits': {
      const { limits } = translation;
      // Only a subscription has a plan. Without an account it is a developer's own login.
      if (account?.mode === 'subscription_stored') {
        await recordAccountLimits(trx, binding, { accountId: account.id, turnId, now, limits });
      }
      return { v: 1, type: 'turn.limits', turnId, limits };
    }
    case 'activity': {
      const { event } = translation;
      const id = event.type === 'activity.started' ? event.activity.id : event.activityId;
      const current = await getActivity(trx, binding, { turnId, id });
      const next = nextActivity(current, event, { turnId, now });
      const activity = next.ok ? (next.value ?? current) : undefined;
      // The end of something that never started.
      if (!activity) return unchanged();
      if (event.type === 'activity.progress' && next.ok && next.value) {
        await saveActivityProgress(trx, binding, activity);
        const { type, activityId, tokens, model } = event;
        return {
          ...{ v: 1, type, turnId, activityId, at: now.toISOString() },
          ...(tokens !== undefined && { tokens }),
          ...(model !== undefined && { model }),
        };
      }
      if (next.ok && next.value) await saveActivity(trx, binding, { sessionId, activity, now });
      // Every harness event is one stored event, so a repeat is stored too. It says the same again.
      return { v: 1, type: 'activity.updated', turnId, activity };
    }
    case 'state': {
      const { state: is, stopped } = translation;
      await setTurnWaiting(trx, binding, { turnId, waitingSince: is === 'waiting' ? now : null, stopped });
      return state(is, stopped);
    }
    case 'taken': {
      const message = await getMessage(trx, binding, translation.messageId);
      const own = message?.turnId ? await getTurn(trx, binding, message.turnId) : undefined;
      if (own?.sessionId !== sessionId || own.status !== 'queued') return unchanged();
      await moveTurn(trx, binding, own, 'joined', now, { joinedTurnId: turnId });
      return { v: 1, type: 'turn.joined', turnId: own.id, into: turnId };
    }
    case 'repository':
      return (
        (await recordRepository(trx, binding, turnId, translation.event, now)) ??
          // Of one that the session does not have any more. Something has to take its place.
          { v: 1, type: 'session.updated', session: await requireSession(trx, binding) }
      );
    case 'packages': {
      const { missing } = translation;
      const events = await recordPackages(trx, binding, { sessionId, turnId, missing, now });
      const last = events.pop();
      for (const event of events) await appendEvent(trx, binding, { sessionId, event });
      // No news, but something has to take its place.
      return last ?? { v: 1, type: 'session.updated', session: await requireSession(trx, binding) };
    }
    case 'connectors': {
      const session = await requireSession(trx, binding);
      const events = await recordHarnessConnectors(trx, binding, {
        ...{ session, turnId, missing: translation.missing, now },
      });
      const last = events.pop();
      for (const event of events) await appendEvent(trx, binding, { sessionId, event });
      return last ?? { v: 1, type: 'session.updated', session };
    }
    case 'servers':
      return recordMachineServers(trx, binding, { turnId, servers: translation.servers });
    case 'answer': {
      const message = await appendMessage(trx, binding, {
        sessionId,
        role: 'assistant',
        body: translation.body,
        turnId,
      });
      return { v: 1, type: 'message.completed', turnId, message };
    }
    case 'approval': {
      const { harnessApprovalId, callId, connector, activityId, questions } = translation;
      const session = await requireSession(trx, binding);
      const call = { server: connector, tool: translation.tool };
      const known = await connectorOfCall(trx, binding, session, call);
      const tool = known?.tool ?? translation.tool;
      const timeoutSeconds = heldSetting(session.effective, 'session.approvalTimeoutSeconds');
      const { record } = await createApproval(trx, binding, {
        harnessApprovalId,
        activityId,
        questions,
        callId,
        connector,
        tool,
        arguments: translation.arguments,
        sessionId,
        turnId,
        source: 'harness',
        ...(known?.rememberable && { rememberConnectorId: known.id }),
        expiresAt: new Date(now.getTime() + timeoutSeconds * 1000),
      });
      return { v: 1, type: 'approval.required', turnId, approval: record.approval };
    }
  }
}

/**
 * Records that the runtime is there and whether the agent is busy. Work counts as activity; merely being connected does not.
 * Returns true when the machine just became ready for turns.
 */
export function ingestHeartbeat(
  db: Db,
  binding: RuntimeBinding,
  working: boolean,
  now: Date,
): Promise<boolean> {
  return withTenant(db, binding, async (trx) => {
    if (!(await lockSession(trx, binding, binding.sessionId))) return false;
    await updateMachine(trx, binding, binding.machineId, { working, lastHeartbeatAt: now });
    if (countsAsActivity(working ? 'runtime_working' : 'keepalive')) {
      await touchSession(trx, binding, binding.sessionId, now);
    }
    return (await markRuntimeConnected(trx, binding, now)).connected;
  });
}
