import type { MachineStatus } from '@yoke/contracts';
import { err, ok, type Result } from './result.ts';

/**
 * Lifecycle of one machine generation. See docs/architecture/session-lifecycle.md.
 * Services never set a status directly; they apply an event here and persist the result.
 */
export type MachineEvent =
  | 'claim' // a worker starts provisioning
  | 'provider_ready' // the provider reports the machine exists
  | 'runtime_connected' // the in-VM runtime completed its handshake
  | 'idle_deadline' // platform idle clock fired
  | 'paused' // the provider confirmed the pause
  | 'pause' // a person wants it paused now
  | 'wake' // a message needs it, or a person who wants to work on it
  | 'end' // lifetime deadline, user ended the session, or policy
  | 'boot_timeout'
  | 'provider_rejected'
  | 'gone'; // the provider lists nothing under this machine's key

const TABLE: Record<MachineStatus, Partial<Record<MachineEvent, MachineStatus>>> = {
  requested: { claim: 'provisioning', end: 'destroying', provider_rejected: 'failed' },
  provisioning: { provider_ready: 'booting', provider_rejected: 'failed', end: 'destroying' },
  booting: { runtime_connected: 'running', boot_timeout: 'destroying', end: 'destroying' },
  running: { idle_deadline: 'pausing', pause: 'pausing', end: 'destroying' },
  pausing: { paused: 'paused', end: 'destroying' },
  paused: { wake: 'resuming', end: 'destroying' },
  resuming: { runtime_connected: 'running', boot_timeout: 'destroying', end: 'destroying' },
  destroying: { gone: 'destroyed' },
  destroyed: {},
  failed: {},
};

export function nextMachineStatus(from: MachineStatus, event: MachineEvent): Result<MachineStatus> {
  const to = TABLE[from][event];
  return to ? ok(to) : err(`machine cannot handle "${event}" while ${from}`);
}

/** A machine that still holds, or may still hold, provider resources. */
export const isLiveMachine = (s: MachineStatus): boolean => s !== 'destroyed' && s !== 'failed';
/** A machine a turn can be sent to right now. */
export const canRunTurns = (s: MachineStatus): boolean => s === 'running';
/** States in which the lifetime deadline still applies. */
export const LIFETIME_BOUND: readonly MachineStatus[] = [
  'booting',
  'running',
  'pausing',
  'paused',
  'resuming',
];
