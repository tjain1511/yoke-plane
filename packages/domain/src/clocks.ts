import type { MachineStatus } from '@yoke/contracts';
import { LIFETIME_BOUND } from './machine.ts';

/**
 * The two platform-owned clocks (ADR 0006). Provider timers are never consulted.
 *
 * Lifetime: fixed at machine creation, never extended by activity or resume.
 * Idle: moves with user input, approval answers, authorised reconnects and runtime
 * heartbeats that report work. A passive connection is not activity.
 */
export interface MachineTimers {
  status: MachineStatus;
  createdAt: Date;
  lastActivityAt: Date;
  working: boolean;
  idleTimeoutSeconds: number;
  maxLifetimeSeconds: number;
}

export type ActivityKind =
  | 'user_message'
  | 'approval_answer'
  | 'interactive_reconnect'
  | 'terminal_input'
  /** Somebody who may use it is connected to the desktop (ADR 0040). */
  | 'desktop_open'
  | 'runtime_working'
  | 'passive_connection'
  | 'keepalive';

const COUNTS: Record<ActivityKind, boolean> = {
  user_message: true,
  approval_answer: true,
  interactive_reconnect: true,
  terminal_input: true,
  desktop_open: true,
  runtime_working: true,
  passive_connection: false,
  keepalive: false,
};
export const countsAsActivity = (kind: ActivityKind): boolean => COUNTS[kind];

const plus = (date: Date, seconds: number): Date => new Date(date.getTime() + seconds * 1000);

export const lifetimeDeadline = (m: Pick<MachineTimers, 'createdAt' | 'maxLifetimeSeconds'>): Date =>
  plus(m.createdAt, m.maxLifetimeSeconds);
export const idleDeadline = (m: Pick<MachineTimers, 'lastActivityAt' | 'idleTimeoutSeconds'>): Date =>
  plus(m.lastActivityAt, m.idleTimeoutSeconds);

export type ClockAction = 'none' | 'pause' | 'destroy';

/** What the clock loop should do with a machine right now. Lifetime always wins. */
export function dueAction(m: MachineTimers, now: Date): ClockAction {
  if (LIFETIME_BOUND.includes(m.status) && now >= lifetimeDeadline(m)) return 'destroy';
  if (m.status === 'running' && !m.working && now >= idleDeadline(m)) return 'pause';
  return 'none';
}

export interface RuntimeSignal {
  status: MachineStatus;
  /** For a running machine: since when it runs. */
  statusChangedAt: Date;
  lastHeartbeatAt: Date | null;
}

/**
 * Whether the runtime of a running machine has been silent for too long to be waited for. Every
 * runtime sends heartbeats, busy or not, so silence means it is gone or cut off. Only running machines
 * count: a paused runtime cannot send, and one that starts or resumes has the boot timeout.
 *
 * `listeningSince` is when the platform began to listen. What was not sent before that, or while a
 * machine was paused, is not silence.
 */
export function isRuntimeLost(
  m: RuntimeSignal,
  { now, listeningSince, limitSeconds }: { now: Date; listeningSince: Date; limitSeconds: number },
): boolean {
  if (m.status !== 'running') return false;
  const heardAt = Math.max(
    m.lastHeartbeatAt?.getTime() ?? 0,
    m.statusChangedAt.getTime(),
    listeningSince.getTime(),
  );
  return now.getTime() - heardAt >= limitSeconds * 1000;
}

/**
 * Seconds to give a provider's own timer as a backstop: the time left on the
 * platform's lifetime plus a margin, capped by what the provider allows.
 */
export function providerBackstopSeconds(
  m: Pick<MachineTimers, 'createdAt' | 'maxLifetimeSeconds'>,
  now: Date,
  providerMaxSeconds: number | null,
  marginSeconds = 300,
): number {
  const left = Math.max(0, Math.ceil((lifetimeDeadline(m).getTime() - now.getTime()) / 1000));
  const wanted = left + marginSeconds;
  return providerMaxSeconds === null ? wanted : Math.min(wanted, providerMaxSeconds);
}
