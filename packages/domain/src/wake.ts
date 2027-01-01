import type { MachineStatus, SessionStatus, TurnStatus } from '@yoke/contracts';
import { isLiveMachine, nextMachineStatus } from './machine.ts';
import { err, ok, type Result } from './result.ts';
import { isTurnFinished } from './turn.ts';

export interface WakeRequest {
  sessionStatus: SessionStatus;
  /** The newest machine of the session. Null when it never had one. */
  machine: {
    status: MachineStatus;
    /** Its session gave it up for another provider. */
    isSuperseded: boolean;
    lifetimeDeadlineAt: Date;
  } | null;
  /** Somebody agreed to a machine without the files of the last one. */
  startNew: boolean;
  now: Date;
}

/**
 * - `ready`: it runs.
 * - `coming`: something else has started or woken it already.
 * - `wake`: it is paused, or about to be, and has to be woken.
 * - `start`: a new one has to be made.
 */
export type WakePlan = 'ready' | 'coming' | 'wake' | 'start';
export type WakeRefusal = 'session_closed' | 'machine_gone';

/**
 * What it takes to have a running machine without a message. Files are never given up silently: without
 * `startNew` a session whose machine is gone is refused, and with it a machine that can be woken is woken.
 */
export function planWake({
  sessionStatus,
  machine,
  startNew,
  now,
}: WakeRequest): Result<WakePlan, WakeRefusal> {
  if (sessionStatus !== 'open') return err('session_closed');
  const isUsable =
    machine !== null &&
    isLiveMachine(machine.status) &&
    machine.status !== 'destroying' &&
    !machine.isSuperseded &&
    now < machine.lifetimeDeadlineAt;
  if (!isUsable) return startNew ? ok('start') : err('machine_gone');
  switch (machine.status) {
    case 'running':
      return ok('ready');
    case 'pausing':
    case 'paused':
      return ok('wake');
    default:
      return ok('coming');
  }
}

export interface PauseRequest {
  sessionStatus: SessionStatus;
  /** Of the newest machine. Null when there is none. */
  machine: MachineStatus | null;
  /** Something runs on it that the platform knows of. */
  working: boolean;
  /** Turns of the session that are not over. */
  turns: readonly TurnStatus[];
  /** What the provider offers: without it a pause would destroy the machine. */
  canPause: boolean;
}
export type PauseRefusal = 'session_closed' | 'busy' | 'not_running' | 'not_supported';

/** The next status of a machine that a person wants to pause now. Null: it is paused, or about to be. */
export function planPause(request: PauseRequest): Result<MachineStatus | null, PauseRefusal> {
  const { sessionStatus, machine, working, turns, canPause } = request;
  if (sessionStatus !== 'open') return err('session_closed');
  if (machine === 'pausing' || machine === 'paused') return ok(null);
  if (machine !== 'running') return err('not_running');
  if (!canPause) return err('not_supported');
  if (working || turns.some((status) => !isTurnFinished(status))) return err('busy');
  const next = nextMachineStatus(machine, 'pause');
  return next.ok ? next : err('not_running');
}

/** Whether the machines of a provider can be paused, by what was recorded of it. Null: nobody knows. */
export function offersPause({ pause }: { pause?: unknown }): boolean | null {
  return pause === 'memory' || pause === 'disk' ? true : pause === 'none' ? false : null;
}
