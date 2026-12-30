import type { MoveSession, Session } from '@yoke/contracts';
import {
  appendEvent,
  enqueueJob,
  getCurrentMachine,
  getProviderProfile,
  listUnfinishedTurns,
  type Machine,
  notifyRuntimeControl,
  setMachineStatus,
  setSessionProfile,
  shareProviderProfile,
  toMachineView,
  updateMachine,
} from '@yoke/db';
import { isLiveMachine, type MoveRefusal, planMove } from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import type { ApiConfig } from './config.ts';
import { ApiError, notFound } from './http/errors.ts';
import type { Action } from './http/tenant.ts';
import { machinesEnded } from './metrics.ts';
import { requireProfile } from './session-start.ts';
import { loadSettings, requireCapacity, type SettingsConfig } from './settings.ts';

const REFUSALS: Record<MoveRefusal, () => ApiError> = {
  session_closed: () => new ApiError('session_closed', 'the session is archived; reopen it to continue'),
  turn_unfinished: () =>
    new ApiError('session_busy', 'a turn is queued or running; wait until it ends, or stop it'),
  same_profile: () => new ApiError('conflict', 'the session already uses this provider profile'),
};

/**
 * Points a session from `writableSession` at another provider profile and gives its machine up. The
 * next message starts a machine there and restores the conversation, as after any other end of a
 * machine, so a move costs nothing until then. What is left to do at the old provider is a job.
 */
export async function moveSession(
  call: Action,
  config: SettingsConfig & Pick<ApiConfig, 'YOKE_ENV'>,
  before: Session,
  { providerProfileId }: MoveSession,
): Promise<Session> {
  const { trx, ctx, now } = call;
  const { id: sessionId, ownerUserId, projectId, provider: from } = before;
  if (!from) throw new Error(`session ${sessionId} has no provider profile`);
  const machine = await getCurrentMachine(trx, ctx, sessionId);
  const turns = await listUnfinishedTurns(trx, ctx, sessionId);
  const plan = planMove({
    sessionStatus: before.status,
    turns: turns.map(({ status }) => status),
    machine: machine?.status ?? null,
    from: from.id,
    to: providerProfileId,
  });
  if (!plan.ok) throw REFUSALS[plan.error]();

  const profile = await getProviderProfile(trx, ctx, providerProfileId);
  if (!profile) throw notFound('provider profile');
  const settings = await loadSettings(trx, ctx, config, { projectId, userId: ownerUserId });
  requireProfile(config, settings, profile, before);
  await requireCapacity(trx, ctx, settings, { ownerUserId, sessionId, now });
  // It may have been deleted since it was read. From here on it cannot be.
  if (!(await shareProviderProfile(trx, ctx, profile.id))) throw notFound('provider profile');

  if (machine && plan.value.machine !== null) await giveUp(call, machine, plan.value.machine);
  const session = await setSessionProfile(trx, ctx, sessionId, profile);
  if (!session) throw notFound('session');
  const { id, kind, name } = profile;
  await appendEvent(trx, ctx, {
    sessionId,
    event: { v: 1, type: 'session.moved', from, to: { id, kind, name } },
  });
  await appendEvent(trx, ctx, { sessionId, event: { v: 1, type: 'session.updated', session } });
  await appendUserAction(
    trx,
    {
      ...ctx,
      action: 'session.move',
      target: { type: 'session', id: sessionId },
      detail: {
        fromProviderProfileId: from.id,
        providerProfileId: id,
        providerProfileVersion: profile.version,
        machineId: machine && isLiveMachine(machine.status) ? machine.id : null,
      },
    },
    now,
  );
  return session;
}

/**
 * From here on no turn can reach the machine and none waits for it. It stays `destroying` until its
 * provider shows nothing of it any more; the job and the reconciler see to that.
 */
async function giveUp({ trx, ctx, now }: Action, machine: Machine, status: Machine['status']): Promise<void> {
  if (status !== machine.status) {
    const change = { machineId: machine.id, from: machine.status, to: status, now };
    const ended = await setMachineStatus(trx, ctx, change);
    if (!ended.ok) throw new Error(`machine ${machine.machineKey} changed while its session was locked`);
    await appendEvent(trx, ctx, {
      sessionId: machine.sessionId,
      event: { v: 1, type: 'machine.status', machine: toMachineView(ended.value) },
    });
    machinesEnded.inc({ reason: 'moved' });
    await notifyRuntimeControl(trx, ctx, machine.id);
  }
  await updateMachine(trx, ctx, machine.id, { supersededAt: now });
  await enqueueJob(trx, ctx, {
    kind: 'vm.destroy',
    key: machine.id,
    payload: { machineId: machine.id, reason: 'moved' },
    runAt: now,
  });
}
