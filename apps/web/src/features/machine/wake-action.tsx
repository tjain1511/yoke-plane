import { Button, type ButtonProps, StatusGlyph, StatusText } from '@yoke/ui';
import { Play } from 'lucide-react';
import type { MachinePower } from './machine-power.ts';
import { useMachinePower } from './machine-power.ts';

/** What goes on with a machine that is not there yet. Null when nothing does. */
export function progressOf({ need, asked, session }: MachinePower): string | null {
  const wakes = session.machine?.status === 'resuming' || (asked && need === 'wake');
  if (wakes) return 'The machine is waking up';
  return need === 'patience' || asked ? 'The machine is starting' : null;
}

export const turnOnLabel = ({ need }: Pick<MachinePower, 'need'>) =>
  need === 'wake' ? 'Wake machine' : 'Start machine';

interface WakeActionProps extends Pick<ButtonProps, 'variant' | 'size' | 'className'> {
  /** What became of the last machine is said right there already. */
  besideReason?: boolean;
}

/**
 * Wakes the machine from wherever the page says that it does not run, and shows in the same place how far
 * that is. Nothing for people who may not do it, and nothing while it runs.
 */
export function WakeAction({ besideReason = false, ...props }: WakeActionProps) {
  const power = useMachinePower();
  if (!power || power.need === 'nothing' || power.need === null) return null;
  const progress = progressOf(power);
  if (progress !== null) {
    return (
      <p role="status" className="flex items-center gap-2 text-sm">
        <StatusGlyph state="starting" />
        <StatusText>{progress}</StatusText>
      </p>
    );
  }
  const problem = power.problem ?? (besideReason ? null : power.failure);
  return (
    <div className="grid justify-items-start gap-1.5">
      <Button variant="outline" size="sm" {...props} onClick={power.turnOn}>
        <Play aria-hidden />
        {turnOnLabel(power)}
      </Button>
      {problem !== null && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}
