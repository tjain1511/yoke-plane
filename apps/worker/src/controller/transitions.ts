import {
  appendAudit,
  appendEvent,
  endTurnActivities,
  getMachine,
  listUnfinishedTurns,
  lockSession,
  type Machine,
  notifyRuntimeControl,
  recordTurnCost,
  setMachineStatus,
  setTurnStatus,
  type TenantScope,
  toMachineView,
  type Trx,
  type Turn,
  withTenant,
} from '@yoke/db';
import { EndReason } from '@yoke/contracts';
import {
  type ClockAction,
  dueAction,
  isLiveMachine,
  isTurnActive,
  LIFETIME_BOUND,
  type MachineEvent,
  nextMachineStatus,
  nextTurnStatus,
  type TurnEvent,
} from '@yoke/domain';
import { machinesEnded, turnsGivenUp } from '../metrics.ts';
import { enqueue } from '../jobs/kinds.ts';
import type { ControllerDeps } from './deps.ts';

// Every change below happens in a transaction that holds the session's row lock, so what it decides
// from the machine and the turns still holds when it commits.

/** Runs `fn` with the machine as it is now, holding its session's lock. Undefined if there is none. */
export function withMachine<T>(
  deps: ControllerDeps,
  tenant: TenantScope,
  machineId: string,
  fn: (trx: Trx, machine: Machine) => Promise<T>,
): Promise<T | undefined> {
  return withTenant(deps.db, tenant, async (trx) => {
    const found = await getMachine(trx, tenant, machineId);
    if (!found) return undefined;
    await lockSession(trx, tenant, found.sessionId);
    const machine = await getMachine(trx, tenant, machineId);
    return machine && fn(trx, machine);
  });
}

export async function appendMachineStatus(trx: Trx, tenant: TenantScope, machine: Machine): Promise<void> {
  await appendEvent(trx, tenant, {
    sessionId: machine.sessionId,
    event: { v: 1, type: 'machine.status', machine: toMachineView(machine) },
  });
}

/**
 * Applies a lifecycle event and tells the session's stream. Throws when the machine cannot take it,
 * which rolls the caller's transaction back.
 */
export async function applyMachineEvent(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Machine,
  event: MachineEvent,
  failure?: string,
): Promise<Machine> {
  const next = nextMachineStatus(machine.status, event);
  if (!next.ok) throw new Error(next.error);
  const changed = await setMachineStatus(trx, tenant, {
    machineId: machine.id,
    from: machine.status,
    to: next.value,
    now: deps.clock.now(),
    ...(failure !== undefined && { failure }),
  });
  if (!changed.ok) throw new Error(`machine ${machine.machineKey} changed while handling "${event}"`);
  await appendMachineStatus(trx, tenant, changed.value);
  return changed.value;
}

export function auditMachine(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Pick<Machine, 'id' | 'sessionId' | 'generation'>,
  action: string,
  { outcome = 'ok', ...detail }: { outcome?: 'ok' | 'failed'; reason?: string } = {},
): Promise<void> {
  return appendAudit(trx, tenant, {
    at: deps.clock.now(),
    actorUserId: null,
    actorKind: 'system',
    action,
    targetType: 'machine',
    targetId: machine.id,
    outcome,
    detail: { sessionId: machine.sessionId, generation: machine.generation, ...detail },
  });
}

/** What the clocks want with this machine now. An agent waiting for an approval is not idle. */
export async function clockAction(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Machine,
): Promise<ClockAction> {
  const working =
    machine.working ||
    (await listUnfinishedTurns(trx, tenant, machine.sessionId)).some(({ status }) => isTurnActive(status));
  // The row holds both deadlines ready computed, so they go in with nothing left to add.
  return dueAction(
    {
      status: machine.status,
      working,
      createdAt: machine.lifetimeDeadlineAt,
      maxLifetimeSeconds: 0,
      lastActivityAt: machine.idleDeadlineAt,
      idleTimeoutSeconds: 0,
    },
    deps.clock.now(),
  );
}

export const isExpired = (deps: ControllerDeps, machine: Machine): boolean =>
  LIFETIME_BOUND.includes(machine.status) && deps.clock.now() >= machine.lifetimeDeadlineAt;

export type TurnEnding =
  /** Also cancels the ones still queued. */
  { how: 'interrupt'; error: EndReason } | { how: 'fail'; error: string };

/**
 * Ends turns that can no longer run. One whose agent is done, and which was only open for what it left running,
 * did not fail: nobody has to send its message again.
 */
export async function endTurns(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  turns: readonly Turn[],
  { how, error }: TurnEnding,
): Promise<void> {
  const now = deps.clock.now();
  const reason = EndReason.safeParse(error).data;
  for (const turn of turns) {
    const backgroundOnly = turn.waitingSince !== null && reason !== undefined;
    const fails = how === 'fail' && !backgroundOnly;
    const interrupt: TurnEvent = turn.status === 'queued' ? 'cancelled' : 'interrupted';
    const next = nextTurnStatus(turn.status, fails ? 'failed' : interrupt);
    if (!next.ok) throw new Error(next.error);
    const changed = await setTurnStatus(trx, tenant, {
      turnId: turn.id,
      from: turn.status,
      to: next.value,
      now,
      error,
    });
    // Its runtime finished it a moment ago.
    if (!changed.ok) continue;
    if (fails) turnsGivenUp.inc();
    const { id: turnId, sessionId } = turn;
    await endTurnActivities(trx, tenant, { sessionId, turnId, over: { by: 'platform' }, now });
    // Its harness cannot say any more what it used. One that was never sent used nothing.
    const cost = isTurnActive(turn.status) && (await recordTurnCost(trx, tenant, { turn, now }));
    await appendEvent(trx, tenant, {
      sessionId: turn.sessionId,
      event: fails
        ? { v: 1, type: 'turn.failed', turnId, error, ...(cost && { cost }) }
        : {
            ...{ v: 1, type: 'turn.interrupted', turnId },
            ...(reason && { reason }),
            ...(backgroundOnly && { backgroundOnly }),
            ...(cost && { cost }),
          },
    });
  }
}

export const listQueuedTurns = async (trx: Trx, tenant: TenantScope, sessionId: string): Promise<Turn[]> =>
  (await listUnfinishedTurns(trx, tenant, sessionId)).filter(({ status }) => status === 'queued');

/** Makes sure that turns still waiting get a machine. One job is enough for all of a session's turns. */
export async function redispatchQueued(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  sessionId: string,
): Promise<void> {
  const [turn] = await listQueuedTurns(trx, tenant, sessionId);
  if (!turn) return;
  await enqueue(trx, tenant, {
    kind: 'turn.dispatch',
    key: turn.id,
    payload: { sessionId, turnId: turn.id, ...(turn.requestId !== null && { requestId: turn.requestId }) },
    runAt: deps.clock.now(),
  });
}

/** Why the platform destroys a machine. Any other reason is treated like `user_ended`. */
export type DestroyReason =
  | 'user_ended'
  | 'user_removed' // its owner is no longer a member of the organization
  | 'session_deleted'
  | 'expired'
  | 'idle_no_pause' // idle, and the provider cannot pause
  | 'pause_failed'
  | 'machine_lost' // the provider no longer has it, or nothing runs in it any more
  | 'runtime_lost' // its runtime went silent, although the provider still has the machine
  | 'boot_timeout'
  | 'provision_failed';

/** Reasons a user should see on the machine. The others follow from what they did or from its deadline. */
const SHOWN = new Set([
  'idle_no_pause',
  'pause_failed',
  'machine_lost',
  'runtime_lost',
  'boot_timeout',
  'provision_failed',
]);

const TURN_ENDINGS: Record<DestroyReason, TurnEnding & { queued: boolean }> = {
  user_ended: { how: 'interrupt', error: 'user_ended', queued: true },
  user_removed: { how: 'interrupt', error: 'user_removed', queued: true },
  // Nobody reads it: what was said in the session goes too.
  session_deleted: { how: 'interrupt', error: 'user_ended', queued: true },
  expired: { how: 'interrupt', error: 'machine_expired', queued: true },
  machine_lost: { how: 'fail', error: 'machine_lost', queued: true },
  runtime_lost: { how: 'fail', error: 'runtime_lost', queued: true },
  // Queued turns never ran on these machines, and get another one.
  idle_no_pause: { how: 'interrupt', error: 'idle_no_pause', queued: false },
  pause_failed: { how: 'interrupt', error: 'pause_failed', queued: false },
  boot_timeout: { how: 'fail', error: 'boot_timeout', queued: false },
  provision_failed: { how: 'fail', error: 'provision_failed', queued: false },
};
const isKnown = (reason: string): reason is DestroyReason => Object.hasOwn(TURN_ENDINGS, reason);

/**
 * Moves a live machine to `destroying`, ends its turns and enqueues the teardown. After this commits
 * the teardown is retried until the provider shows nothing.
 */
export async function beginDestroy(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Machine,
  reason: string,
  { keepQueued = false }: { keepQueued?: boolean } = {},
): Promise<Machine> {
  if (!isLiveMachine(machine.status)) return machine;
  let current = machine;
  if (machine.status !== 'destroying') {
    current = await applyMachineEvent(
      trx,
      deps,
      tenant,
      machine,
      reason === 'boot_timeout' ? 'boot_timeout' : 'end',
      SHOWN.has(reason) ? reason : undefined,
    );
    const ending = TURN_ENDINGS[isKnown(reason) ? reason : 'user_ended'];
    const turns = (await listUnfinishedTurns(trx, tenant, machine.sessionId)).filter(
      (turn) =>
        turn.status !== 'queued' ||
        (ending.queued &&
          !keepQueued &&
          // A message sent after the deadline was never meant for this machine.
          !(reason === 'expired' && turn.createdAt >= machine.lifetimeDeadlineAt)),
    );
    await endTurns(trx, deps, tenant, turns, ending);
    machinesEnded.inc({ reason: isKnown(reason) ? reason : 'user_ended' });
    await auditMachine(trx, deps, tenant, machine, 'machine.destroy', { reason });
    await notifyRuntimeControl(trx, tenant, machine.id);
  }
  await enqueue(trx, tenant, {
    kind: 'vm.destroy',
    key: machine.id,
    payload: { machineId: machine.id, reason },
    runAt: deps.clock.now(),
  });
  return current;
}

/** Records that the provider has nothing left of a machine in `destroying`. */
export async function finishDestroy(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Machine,
  reason: string,
): Promise<void> {
  await applyMachineEvent(trx, deps, tenant, machine, 'gone');
  await auditMachine(trx, deps, tenant, machine, 'machine.destroyed', { reason });
  // After a boot timeout the retry is already enqueued, and it counts the attempts. Nothing waits for
  // a machine that its session gave up.
  if (machine.failure === 'boot_timeout' || machine.supersededAt !== null) return;
  await redispatchQueued(trx, deps, tenant, machine.sessionId);
}

/** For a machine the provider no longer has: there is nothing to tear down. */
export async function markLost(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machine: Machine,
  options: { keepQueued?: boolean } = {},
): Promise<void> {
  const destroying = await beginDestroy(trx, deps, tenant, machine, 'machine_lost', options);
  await finishDestroy(trx, deps, tenant, destroying, 'machine_lost');
}
