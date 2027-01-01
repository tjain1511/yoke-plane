import type { MachineStatus, SessionState, TurnStatus } from '@yoke/contracts';
import { Archive, Circle, Hand, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn.ts';
import { Badge } from './layout.tsx';
import { type MachineGlyphState, StatusGlyph } from './status-glyph.tsx';

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'destructive';

export interface StatusDisplay {
  label: string;
  tone: StatusTone;
  /** The status is on its way to another one. */
  active: boolean;
}

const display = (label: string, tone: StatusTone, active = false): StatusDisplay => ({ label, tone, active });

export interface MachineStatusDisplay extends StatusDisplay {
  /** The small computer that stands for it. */
  glyph: MachineGlyphState;
}

const machine = (glyph: MachineGlyphState, ...rest: Parameters<typeof display>): MachineStatusDisplay => ({
  ...display(...rest),
  glyph,
});

export const MACHINE_STATUS_DISPLAY: Record<MachineStatus, MachineStatusDisplay> = {
  requested: machine('starting', 'Requested', 'neutral', true),
  provisioning: machine('starting', 'Provisioning', 'info', true),
  booting: machine('starting', 'Starting', 'info', true),
  running: machine('awake', 'Running', 'success'),
  pausing: machine('stopping', 'Pausing', 'info', true),
  paused: machine('asleep', 'Paused', 'warning'),
  resuming: machine('starting', 'Resuming', 'info', true),
  destroying: machine('stopping', 'Shutting down', 'neutral', true),
  destroyed: machine('off', 'Shut down', 'neutral'),
  failed: machine('broken', 'Failed', 'destructive'),
};

/** What a session does, which is not what its machine does. */
export const SESSION_STATE_DISPLAY: Record<SessionState, StatusDisplay> = {
  working: display('Working', 'info', true),
  awaiting_approval: display('Needs approval', 'warning'),
  queued: display('Queued', 'neutral', true),
  background: display('Background tasks', 'info', true),
  idle: display('Idle', 'neutral'),
  failed: display('Failed', 'destructive'),
  archived: display('Archived', 'neutral'),
};

export const TURN_STATUS_DISPLAY: Record<TurnStatus, StatusDisplay> = {
  queued: display('Queued', 'neutral', true),
  dispatched: display('Sent', 'info', true),
  running: display('Working', 'info', true),
  awaiting_approval: display('Needs approval', 'warning'),
  completed: display('Completed', 'success'),
  failed: display('Failed', 'destructive'),
  interrupted: display('Interrupted', 'warning'),
  cancelled: display('Cancelled', 'neutral'),
  joined: display('Read in another turn', 'neutral'),
};

export type StatusProps = (
  | { kind: 'machine'; status: MachineStatus }
  | { kind: 'session'; status: SessionState }
  | { kind: 'turn'; status: TurnStatus }
) & {
  className?: string;
};

export const machineLabel = (status: MachineStatus) =>
  `Machine ${MACHINE_STATUS_DISPLAY[status].label.toLowerCase()}`;

function lookUp(props: StatusProps): StatusDisplay {
  switch (props.kind) {
    case 'machine':
      return MACHINE_STATUS_DISPLAY[props.status];
    case 'session':
      return SESSION_STATE_DISPLAY[props.status];
    case 'turn':
      return TURN_STATUS_DISPLAY[props.status];
  }
}

const DOT_COLOURS: Record<StatusTone, string> = {
  neutral: 'bg-muted-foreground',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
};

function Dot({ tone, active }: StatusDisplay) {
  return (
    <span
      aria-hidden
      className={cn('size-2 shrink-0 rounded-full', DOT_COLOURS[tone], active && 'animate-skeleton')}
    />
  );
}

export const TEXT_COLOURS: Record<StatusTone, string> = {
  neutral: 'text-muted-foreground',
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  destructive: 'text-destructive',
};

/** The machine of a session as its small computer, in the colour of its status. Put text beside it. */
export function MachineGlyph({ status, className }: { status: MachineStatus; className?: string }) {
  const { glyph, tone } = MACHINE_STATUS_DISPLAY[status];
  return <StatusGlyph state={glyph} className={cn(TEXT_COLOURS[tone], className)} />;
}

/** The pictures of the conversation. What does not go on stands still. */
const SESSION_PICTURES: Record<SessionState, ReactNode> = {
  working: <StatusGlyph state="working" />,
  awaiting_approval: <Hand className="size-3.5" />,
  queued: <StatusGlyph state="queued" />,
  background: <StatusGlyph state="tool" />,
  idle: <Circle className="size-2.5" strokeWidth={3} />,
  failed: <TriangleAlert className="size-3.5" />,
  archived: <Archive className="size-3.5" />,
};

/** What a session does, as a picture of 16 pixels in the colour of that. Put text beside it. */
export function SessionGlyph({ state, className }: { state: SessionState; className?: string }) {
  const { tone } = SESSION_STATE_DISPLAY[state];
  return (
    <span
      aria-hidden
      data-session-state={state}
      className={cn('inline-flex size-4 shrink-0 items-center justify-center', TEXT_COLOURS[tone], className)}
    >
      {SESSION_PICTURES[state]}
    </span>
  );
}

/** The computer of a machine, what a session does, or a coloured dot for a turn. */
function Mark(props: StatusProps) {
  if (props.kind === 'machine') return <MachineGlyph status={props.status} />;
  if (props.kind === 'session') return <SessionGlyph state={props.status} />;
  return <Dot {...TURN_STATUS_DISPLAY[props.status]} />;
}

/** A small picture or dot with its text, for lists and toolbars. Colour never stands alone. */
export function StatusDot(props: StatusProps) {
  return (
    <span className={cn('inline-flex items-center gap-2 text-sm', props.className)}>
      <Mark {...props} />
      {lookUp(props).label}
    </span>
  );
}

export function StatusBadge(props: StatusProps) {
  const { label, tone } = lookUp(props);
  return (
    <Badge variant={tone === 'neutral' ? 'secondary' : tone} className={props.className}>
      <Mark {...props} />
      {label}
    </Badge>
  );
}
