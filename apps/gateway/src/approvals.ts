import {
  appendAudit,
  appendEvent,
  type ApprovalRecord,
  createApproval,
  expireApproval,
  getApproval,
  getSession,
  getTurn,
  listPendingApprovals,
  lockSession,
  newId,
  setTurnStatus,
  type Trx,
  type Turn,
  withTenant,
} from '@yoke/db';
import { heldSetting, nextTurnStatus, type TurnEvent } from '@yoke/domain';
import { type Caller, runningTurn } from './access.ts';
import type { Gateway } from './dependencies.ts';

/** Hold the session lock, so that the status in `turn` is current. */
async function moveTurn(trx: Trx, caller: Caller, turn: Turn, event: TurnEvent, now: Date): Promise<Turn> {
  const next = nextTurnStatus(turn.status, event);
  if (!next.ok) throw new Error(next.error);
  const change = { turnId: turn.id, from: turn.status, to: next.value, now };
  const moved = await setTurnStatus(trx, caller, change);
  if (!moved.ok) throw new Error(`turn ${turn.id} changed while its session was locked`);
  return moved.value;
}

/**
 * Locks the session and makes sure that its stream shows the turn as started: a call can arrive here
 * before the harness's first event reaches the api. Undefined when the turn has ended.
 */
export async function lockStartedTurn(trx: Trx, caller: Caller, now: Date): Promise<Turn | undefined> {
  if (!(await lockSession(trx, caller, caller.sessionId))) return undefined;
  const turn = await runningTurn(trx, caller);
  if (turn?.status !== 'dispatched') return turn;
  const started = await moveTurn(trx, caller, turn, 'first_event', now);
  const { id: turnId, model, reasoningEffort, permissionMode } = turn;
  await appendEvent(trx, caller, {
    sessionId: caller.sessionId,
    event: { v: 1, type: 'turn.started', turnId, model, reasoningEffort, permissionMode },
  });
  return started;
}

/**
 * Asks the session's owner about one call, for as long as the session's settings say, like the
 * approvals of its harness. Undefined when the turn has ended.
 */
export async function askApproval(
  trx: Trx,
  caller: Caller,
  call: { connector: string; tool: string; args: unknown; rememberConnectorId?: string },
  now: Date,
): Promise<ApprovalRecord | undefined> {
  const { sessionId, turnId } = caller;
  const turn = await lockStartedTurn(trx, caller, now);
  if (!turn) return undefined;
  const session = await getSession(trx, caller, sessionId);
  if (!session) throw new Error(`turn ${turnId} has no session`);
  const timeoutSeconds = heldSetting(session.effective, 'session.approvalTimeoutSeconds');
  await moveTurn(trx, caller, turn, 'approval_required', now);
  const { record } = await createApproval(trx, caller, {
    sessionId,
    turnId,
    callId: newId(),
    source: 'gateway',
    connector: call.connector,
    tool: call.tool,
    arguments: call.args,
    rememberConnectorId: call.rememberConnectorId,
    expiresAt: new Date(now.getTime() + timeoutSeconds * 1000),
  });
  await appendEvent(trx, caller, {
    sessionId,
    event: { v: 1, type: 'approval.required', turnId, approval: record.approval },
  });
  return record;
}

export type ApprovalOutcome = 'allowed' | 'denied' | 'expired';

/**
 * Waits for the answer. The worker expires overdue approvals too; whoever is first does it. When
 * `signal` aborts, nobody would use an answer any more, so the question is withdrawn.
 */
export async function waitForAnswer(
  gateway: Pick<Gateway, 'db' | 'clock' | 'signals' | 'timings'>,
  caller: Caller,
  approvalId: string,
  signal: AbortSignal,
): Promise<ApprovalOutcome> {
  const { db, clock, signals, timings } = gateway;
  const outcomeOf = ({ approval }: ApprovalRecord) =>
    approval.status === 'pending' ? undefined : approval.status;
  for (;;) {
    const woken = new AbortController();
    const changed = signals.next(caller.sessionId, timings.pollMs, AbortSignal.any([signal, woken.signal]));
    try {
      const record = await withTenant(db, caller, (trx) => getApproval(trx, caller, approvalId));
      if (!record) return 'expired';
      const outcome = outcomeOf(record);
      if (outcome) return outcome;
      if (signal.aborted || clock.now() >= new Date(record.approval.expiresAt)) {
        const reason = signal.aborted ? 'withdrawn' : 'timeout';
        const closed = await withTenant(db, caller, (trx) =>
          closeApproval(trx, caller, approvalId, reason, clock.now()),
        );
        // Otherwise it was answered a moment ago, which the next round finds.
        if (closed) return 'expired';
      } else {
        await changed;
      }
    } finally {
      woken.abort();
    }
  }
}

async function closeApproval(
  trx: Trx,
  caller: Caller,
  approvalId: string,
  reason: 'timeout' | 'withdrawn',
  now: Date,
): Promise<boolean> {
  const { sessionId, turnId } = caller;
  if (!(await lockSession(trx, caller, sessionId))) return false;
  const record = await expireApproval(trx, caller, approvalId);
  if (!record) return false;
  const { approval } = record;
  await appendEvent(trx, caller, { sessionId, event: { v: 1, type: 'approval.resolved', turnId, approval } });
  await appendAudit(trx, caller, {
    at: now,
    actorUserId: null,
    actorKind: 'system',
    action: 'approval.expired',
    targetType: 'approval',
    targetId: approval.id,
    outcome: 'denied',
    detail: { sessionId, turnId, connector: approval.connector, tool: approval.tool, reason },
  });
  const open = await listPendingApprovals(trx, caller, sessionId);
  const turn = await getTurn(trx, caller, turnId);
  if (turn?.status === 'awaiting_approval' && !open.some((other) => other.approval.turnId === turnId)) {
    await moveTurn(trx, caller, turn, 'approval_resolved', now);
  }
  return true;
}
