import type { Session } from '@yoke/contracts';
import { Button } from '@yoke/ui';
import { useQuery } from '@tanstack/react-query';
import { SquareTerminal } from 'lucide-react';
import { useId } from 'react';
import { queryKeys } from '../../api/queries.ts';
import { accessOf } from '../../lib/access.ts';
import { useServices } from '../../services.tsx';
import { useOrg } from '../shell/org-context.ts';
import { REFUSAL_TEXTS } from './end-texts.ts';

interface TerminalButtonProps {
  org: string;
  session: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Shows and hides the terminal. Only there for people who may have one in this session. */
export function TerminalButton({ org, session, open, onOpenChange }: TerminalButtonProps) {
  const { api } = useServices();
  const { organization } = useOrg();
  const reasonId = useId();
  const access = useQuery({
    // Another state of the machine is another answer.
    queryKey: [...queryKeys.access(org, session.id), session.status, session.machine?.status],
    queryFn: ({ signal }) => api.access(org, session.id, signal),
    enabled: accessOf(organization.role).openAccess,
    placeholderData: (before) => before,
  });
  const terminal = access.data?.terminal;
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
