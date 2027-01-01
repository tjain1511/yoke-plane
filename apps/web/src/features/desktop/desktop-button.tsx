import type { Session } from '@yoke/contracts';
import { Button } from '@yoke/ui';
import { Monitor } from 'lucide-react';
import { useId } from 'react';
import { useMachinePower } from '../machine/machine-power.ts';
import { DESKTOP_REFUSALS } from './desktop-texts.ts';
import { useDesktopOffer } from './use-desktop-offer.ts';

interface DesktopButtonProps {
  org: string;
  session: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Shows and hides the desktop. Only there for people who may use or watch it. */
export function DesktopButton({ org, session, open, onOpenChange }: DesktopButtonProps) {
  const reasonId = useId();
  const offer = useDesktopOffer(org, session);
  const power = useMachinePower();
  if (!offer) return null;
  const reason = offer.refusal && DESKTOP_REFUSALS[offer.refusal];
  if (!offer.available && reason === null && !open) return null;
  // Who may turn the machine on does so with this button, and waits in the panel.
  const isOff = power !== null && power.need !== null && power.need !== 'nothing';
  const waits = offer.refusal === 'machine_not_running' && isOff;
  const disabled = !offer.available && !waits && !open;
  return (
    <>
      <Button
        variant={open ? 'secondary' : 'ghost'}
        size="sm"
        aria-label="Desktop"
        aria-expanded={open}
        // Not `disabled`: the reason has to be found with the keyboard, too.
        aria-disabled={disabled}
        aria-describedby={disabled ? reasonId : undefined}
        title={disabled ? (reason ?? undefined) : undefined}
        className="max-lg:px-2 pointer-coarse:min-w-11"
        onClick={() => {
          if (!disabled) onOpenChange(!open);
        }}
      >
        <Monitor aria-hidden />
        <span className="max-lg:hidden">Desktop</span>
      </Button>
      {disabled && (
        <span id={reasonId} hidden>
          {reason}
        </span>
      )}
    </>
  );
}
