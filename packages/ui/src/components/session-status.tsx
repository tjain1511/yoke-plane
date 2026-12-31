import type { MachineView, SessionState } from '@yoke/contracts';
import { cn } from '../lib/cn.ts';
import { useChange } from '../lib/use-change.ts';
import { Badge } from './layout.tsx';
import { StatusGlyph, type StatusGlyphProps, type StatusGlyphState } from './status-glyph.tsx';
import { MACHINE_STATUS_DISPLAY, machineLabel, type StatusTone, TEXT_COLOURS } from './status.tsx';

/** The one status of a session: its machine, and what the agent does there. */
export interface SessionStatus {
  label: string;
  tone: StatusTone;
  glyph: StatusGlyphState;
  /** Both in full, for a tooltip and for screen readers. */
  detail: string;
}

export interface SessionStatusInput {
  /** Null: not known yet. */
  state: SessionState | null;
  machine: Pick<MachineView, 'status'> | null;
  /** Why the last turn or the machine failed, in words. */
  reason?: string | null;
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * What needs the person comes first: an approval, then a failure. Then what the agent does, then the
 * machine. Two exceptions, because the machine says more there: one on its way is why a message still
 * waits, and nobody works on one that does not run.
 */
export function sessionStatus({ state, machine, reason }: SessionStatusInput): SessionStatus {
  const words = machine ? machineLabel(machine.status) : 'No machine';
  const display = machine && MACHINE_STATUS_DISPLAY[machine.status];
  const runs = machine?.status === 'running';
  const because = reason ? `: ${reason}` : '';
  const before = (agent: string) => `${agent} · ${lowerFirst(words)}`;
  const after = (agent: string) => `${words} · ${agent}`;

  if (state === 'awaiting_approval') {
    return {
      ...{ label: 'Needs approval', tone: 'warning', glyph: 'asking' },
      detail: before('Waits for approval'),
    };
  }
  if (state === 'failed') {
    return {
      ...{ label: 'Failed', tone: 'destructive', glyph: 'broken' },
      detail: before(`The last turn failed${because}`),
    };
  }
  if (machine?.status === 'failed') {
    const waits = state === 'queued' ? ' · a message is queued' : '';
    return {
      ...{ label: 'Failed', tone: 'destructive', glyph: 'broken' },
      detail: `${words}${because}${waits}`,
    };
  }
  if (state === 'working' && runs) {
    return { label: 'Working', tone: 'info', glyph: 'busy', detail: after('agent is working') };
  }
  if (state === 'queued' && display?.glyph !== 'starting') {
    return { label: 'Queued', tone: 'neutral', glyph: 'waiting', detail: before('A message is queued') };
  }
  if (state === 'background' && runs) {
    return {
      ...{ label: 'Background tasks', tone: 'info', glyph: 'tending' },
      detail: after('background tasks are running'),
    };
  }
  const also =
    state === 'archived'
      ? 'session is archived'
      : state === 'queued'
        ? 'a message is queued'
        : state === 'idle' && runs
          ? 'agent is idle'
          : null;
  const detail = also === null ? words : after(also);
  if (!machine || !display) return { label: 'No machine', tone: 'neutral', glyph: 'off', detail };
  const { tone, glyph } = display;
  // How far a machine is on its way is for the details of the session.
  const label =
    machine.status === 'resuming' ? 'Waking up' : glyph === 'starting' ? 'Starting' : display.label;
  return { label, tone, glyph, detail };
}

export interface SessionStatusGlyphProps extends Pick<StatusGlyphProps, 'size' | 'className'> {
  status: SessionStatus;
  /** With a dot: there is an answer that the person has not seen. */
  unread?: boolean;
}

/** The status as the small computer alone. Put its `detail` where it can be read. */
export function SessionStatusGlyph({ status, unread = false, size, className }: SessionStatusGlyphProps) {
  return (
    <span aria-hidden className={cn('relative inline-flex shrink-0', TEXT_COLOURS[status.tone], className)}>
      <StatusGlyph state={status.glyph} {...(size && { size })} />
      {unread && <span data-unread className="absolute -right-0.5 bottom-0 size-2 rounded-full bg-brand" />}
    </span>
  );
}

/** The status with its word, and a trace of colour when it is another one. The tooltip has the rest. */
export function SessionStatusBadge({ status, className }: { status: SessionStatus; className?: string }) {
  const change = useChange(status.label);
  return (
    <Badge
      {...change}
      variant={status.tone === 'neutral' ? 'secondary' : status.tone}
      title={status.detail}
      className={cn('highlight', className)}
    >
      <StatusGlyph state={status.glyph} />
      {status.label}
    </Badge>
  );
}
