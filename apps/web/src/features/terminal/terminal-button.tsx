import type { Session } from '@yoke/contracts';
import { Button } from '@yoke/ui';
import { SquareTerminal } from 'lucide-react';
import { useId } from 'react';
import { REFUSAL_TEXTS } from './end-texts.ts';
import { useTerminalAccess } from './use-terminal-access.ts';

interface TerminalButtonProps {
  org: string;
  session: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Shows and hides the terminal. Only there for people who may have one in this session. */
export function TerminalButton({ org, session, open, onOpenChange }: TerminalButtonProps) {
  const reasonId = useId();
  const terminal = useTerminalAccess(org, session);
  if (!terminal) return null;
  const reason = terminal.refusal && REFUSAL_TEXTS[terminal.refusal];
  if (!terminal.available && reason === null && !open) return null;
  // Without a machine the terminal waits for it.
  const disabled = !terminal.available && terminal.refusal !== 'machine_not_running' && !open;
  return (
    <>
      <Button
        variant={open ? 'secondary' : 'ghost'}
        size="sm"
        aria-label="Terminal"
        aria-expanded={open}
        // Not `disabled`: the reason has to be found with the keyboard, too.
        aria-disabled={disabled}
        aria-describedby={disabled ? reasonId : undefined}
        title={disabled ? (reason ?? undefined) : undefined}
        className="max-lg:px-2 pointer-coarse:min-w-10"
        onClick={() => {
          if (!disabled) onOpenChange(!open);
        }}
      >
        <SquareTerminal aria-hidden />
        <span className="max-lg:hidden">Terminal</span>
      </Button>
      {disabled && (
        <span id={reasonId} hidden>
          {reason}
        </span>
      )}
    </>
  );
}
