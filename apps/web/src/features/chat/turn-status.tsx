import type { MachineView, TurnStatus } from '@yoke/contracts';
import { StatusGlyph, StatusText } from '@yoke/ui';
import { ShieldQuestion } from 'lucide-react';

const isRunning = (machine: MachineView | null) => machine?.status === 'running';

function describe(status: TurnStatus, machine: MachineView | null): string {
  switch (status) {
    case 'queued':
      return isRunning(machine) ? 'Queued' : 'Waiting for the machine';
    case 'dispatched':
      return 'Sent to the agent';
    case 'awaiting_approval':
      return 'Waiting for an approval';
    default:
      return 'Working';
  }
}

/** The last line of the conversation while a turn is not finished. */
export function TurnStatusLine({
  status,
  machine,
  waitsFor = null,
  stopped = false,
}: {
  status: TurnStatus;
  machine: MachineView | null;
  /** The agent has answered, and this still runs. */
  waitsFor?: string | null;
  /** Or a person has stopped it, and that alone. */
  stopped?: boolean;
}) {
  const text =
    status === 'running' && waitsFor
      ? `${stopped ? 'Stopped' : 'Answered'}. Still running: ${waitsFor}`
      : describe(status, machine);
  return (
    <p role="status" className="arrive flex items-center gap-2 text-sm text-muted-foreground">
      {status === 'awaiting_approval' ? (
        <>
          <ShieldQuestion aria-hidden className="mx-0.5 size-4 text-warning" />
          {text}
        </>
      ) : (
        <>
          <StatusGlyph size="md" state={status === 'queued' ? 'queued' : 'working'} />
          <StatusText>{text}</StatusText>
        </>
      )}
    </p>
  );
}
