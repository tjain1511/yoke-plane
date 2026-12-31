import type { Session } from '@yoke/contracts';
import { Button } from '@yoke/ui';
import { Monitor } from 'lucide-react';
import { useId } from 'react';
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
  if (!offer) return null;
  const reason = offer.refusal && DESKTOP_REFUSALS[offer.refusal];
  if (!offer.available && reason === null && !open) return null;
  const disabled = !offer.available && !open;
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
