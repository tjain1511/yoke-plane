import { MonitorOff } from 'lucide-react';
import type { ReactNode } from 'react';

interface MachineNoticeProps {
  title: string;
  /** What is still there, and what helps. */
  children: ReactNode;
  action?: ReactNode;
}

/** Why a tab cannot do all it does with a running machine. Once, above everything else in it. */
export function MachineNotice({ title, children, action }: MachineNoticeProps) {
  return (
    <div
      role="status"
      className="flex shrink-0 items-start gap-2 border-b border-border px-4 py-3 text-sm text-muted-foreground"
    >
      <MonitorOff aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="grid min-w-0 flex-1 justify-items-start gap-1">
        <p className="font-medium text-foreground">{title}</p>
        <p>{children}</p>
        {action}
      </div>
    </div>
  );
}

/** Beside a control that is off. The notice above says what helps. */
export const WhenRunning = () => (
  <span className="text-xs text-muted-foreground">Available when the machine runs</span>
);
