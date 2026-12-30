import type { MachineStatus, MachineView } from '@yoke/contracts';
import { IconButton, Tooltip } from '@yoke/ui';
import { TriangleAlert } from 'lucide-react';
import { formatDateTime } from '../../lib/format.ts';

/** How long before the end of a machine the warning shows. */
export const WORK_AT_RISK_WARNING_MS = 48 * 60 * 60 * 1000;

/** With files that can still be saved. */
const HAS_WORK: readonly MachineStatus[] = ['booting', 'running', 'pausing', 'paused', 'resuming'];

/** Whether the machine is destroyed soon, and there is still time to save the work on it. */
export const isWorkAtRisk = (machine: MachineView | null, now: number): machine is MachineView =>
  machine !== null &&
  HAS_WORK.includes(machine.status) &&
  machine.lifetimeDeadlineAt !== null &&
  new Date(machine.lifetimeDeadlineAt).getTime() - now <= WORK_AT_RISK_WARNING_MS;

export const endOfMachine = ({ lifetimeDeadlineAt }: MachineView) =>
  lifetimeDeadlineAt
    ? `This machine will be destroyed at ${formatDateTime(lifetimeDeadlineAt)}`
    : 'This machine will be destroyed soon';

/** The warning for a list, which has room for a symbol only. The chat has it in full. */
export function WorkAtRisk({ machine }: { machine: MachineView }) {
  return (
    <Tooltip
      openOnPress
      delayMs={100}
      content={
        <>
          <span className="block font-medium">{endOfMachine(machine)}</span>
          Work that is not pushed or exported by then will be lost. The conversation is kept.
        </>
      }
    >
      {/* Relative also to be above the link that fills the row. For a finger it is larger, which the row does not show. */}
      <IconButton
        label="Work at risk"
        className="relative size-7 cursor-help rounded-full text-warning hover:bg-warning/10 hover:text-warning pointer-coarse:-mx-3 pointer-coarse:-my-2"
      >
        <TriangleAlert aria-hidden />
      </IconButton>
    </Tooltip>
  );
}
