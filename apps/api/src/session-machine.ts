import type { Session, WakeMachine } from '@yoke/contracts';
import {
  appendEvent,
  enqueueJob,
  getCurrentMachine,
  getProviderProfile,
  getSession,
  getSessionProviderProfile,
  listUnfinishedTurns,
  setMachineStatus,
  toMachineView,
  touchSession,
} from '@yoke/db';
import {
  offersPause,
  type PauseRefusal,
  planPause,
  planWake,
  type WakePlan,
  type WakeRefusal,
} from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import type { ApiConfig } from './config.ts';
import { ApiError, notFound } from './http/errors.ts';
import type { Action } from './http/tenant.ts';
import { requireProfile } from './session-start.ts';
import { loadSettings, requireBudget, requireCapacity, type SettingsConfig } from './settings.ts';

const closed = () => new ApiError('session_closed', 'the session is archived; reopen it to continue');

const WAKE_REFUSALS: Record<WakeRefusal, () => ApiError> = {
  session_closed: closed,
  machine_gone: () =>
    new ApiError(
      'machine_gone',
      'the session has no machine to wake, and the files of an earlier one are gone; ask for a new one with startNew',
    ),
};

type MachineConfig = SettingsConfig & Pick<ApiConfig, 'YOKE_ENV'>;

/**
 * Makes sure that the machine of a session from `writableSession` runs soon, without a message and without a
 * harness account. Only the intent is written here; the worker does the rest. It counts as activity, so
 * that the machine is not paused again at once.
 */
export async function wakeMachine(
  call: Action,
  config: MachineConfig,
  session: Session,
  { startNew }: WakeMachine,
): Promise<Session> {
  const { trx, ctx, now, requestId } = call;
  const { id: sessionId } = session;
  const machine = await getCurrentMachine(trx, ctx, sessionId);
  const plan = planWake({
    sessionStatus: session.status,
    machine: machine
      ? {
          status: machine.status,
          isSuperseded: machine.supersededAt !== null,
          lifetimeDeadlineAt: machine.lifetimeDeadlineAt,
        }
      : null,
    startNew,
    now,
  });
  if (!plan.ok) throw WAKE_REFUSALS[plan.error]();
  await requireRoom(call, config, session, plan.value);

  await touchSession(trx, ctx, sessionId, now);
  if (plan.value === 'wake' || plan.value === 'start') {
    // With the machine in the key: a request about the one before must not stand in the way of this one.
    const after = machine?.generation ?? 0;
    await enqueueJob(trx, ctx, {
      kind: 'session.wake',
      key: `${sessionId}:${plan.value}${String(after)}`,
      payload: {
        sessionId,
        startAfter: plan.value === 'start' ? after : null,
        ...(requestId !== undefined && { requestId }),
      },
      runAt: now,
    });
    await appendUserAction(
      trx,
      {
        ...ctx,
        action: plan.value === 'start' ? 'machine.start' : 'machine.wake',
        target: { type: 'session', id: sessionId },
        detail: { machineId: machine?.id ?? null, generation: machine?.generation ?? null },
      },
      now,
    );
  }
  return sessionAfter(call, sessionId);
}

/** As for a message that needs the machine, but nothing about a harness, its account or what a turn costs. */
async function requireRoom(
  { trx, ctx, now }: Action,
  config: MachineConfig,
  session: Session,
  plan: WakePlan,
): Promise<void> {
  if (plan === 'ready' || plan === 'coming') return;
  const { projectId, ownerUserId, id: sessionId } = session;
  const settings = await loadSettings(trx, ctx, config, { projectId, userId: ownerUserId });
  // It has its place already, but a paused machine used no hours.
  if (plan === 'wake') return requireBudget(trx, ctx, settings, now);
  const profile = session.provider && (await getProviderProfile(trx, ctx, session.provider.id));
  if (!profile) {
    const message = 'the provider profile of this session was removed; move the session to another one';
    throw new ApiError('provider_incompatible', message);
  }
  requireProfile(config, settings, profile, session);
  await requireCapacity(trx, ctx, settings, { ownerUserId, sessionId, now });
}

const PAUSE_REFUSALS: Record<PauseRefusal, () => ApiError> = {
  session_closed: closed,
  busy: () => new ApiError('session_busy', 'the agent is working; wait until it is done, or stop it'),
  not_running: () => new ApiError('machine_not_running', 'the session has no running machine to pause'),
  not_supported: () =>
    new ApiError('not_supported_by_machine', 'the provider of this session cannot pause machines'),
};

/** Pauses the machine of a session from `writableSession` now instead of after its idle time. */
export async function pauseMachine(call: Action, session: Session): Promise<Session> {
  const { trx, ctx, now } = call;
  const { id: sessionId } = session;
  const machine = await getCurrentMachine(trx, ctx, sessionId);
  const profile = await getSessionProviderProfile(trx, ctx, sessionId);
  const plan = planPause({
    sessionStatus: session.status,
    machine: machine && machine.supersededAt === null ? machine.status : null,
    working: machine?.working ?? false,
    turns: (await listUnfinishedTurns(trx, ctx, sessionId)).map(({ status }) => status),
    // When it is not known, a pause could destroy the machine.
    canPause: offersPause(profile?.capabilities ?? {}) === true,
  });
  if (!plan.ok) throw PAUSE_REFUSALS[plan.error]();
  if (plan.value === null || !machine) return session;

  const change = { machineId: machine.id, from: machine.status, to: plan.value, now };
  const pausing = await setMachineStatus(trx, ctx, change);
  if (!pausing.ok) throw new Error(`machine ${machine.machineKey} changed while its session was locked`);
  await appendEvent(trx, ctx, {
    sessionId,
    event: { v: 1, type: 'machine.status', machine: toMachineView(pausing.value) },
  });
  await enqueueJob(trx, ctx, {
    kind: 'vm.pause',
    key: machine.id,
    payload: { machineId: machine.id, reason: 'user' },
    runAt: now,
  });
  await appendUserAction(
    trx,
    {
      ...ctx,
      action: 'machine.pause',
      target: { type: 'session', id: sessionId },
      detail: { machineId: machine.id, generation: machine.generation },
    },
    now,
  );
  return sessionAfter(call, sessionId);
}

async function sessionAfter({ trx, ctx }: Action, sessionId: string): Promise<Session> {
  const session = await getSession(trx, ctx, sessionId);
  if (!session) throw notFound('session');
  return session;
}
