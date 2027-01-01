import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  type SessionStatus,
  SessionStatusBadge,
} from '@yoke/ui';
import { Pause, Play } from 'lucide-react';
import { turnOnLabel } from './wake-action.tsx';
import { useMachinePower } from './machine-power.ts';

/** The status of the session, which opens what can be done about its machine. */
export function MachineStatusMenu({ status, className }: { status: SessionStatus; className?: string }) {
  const power = useMachinePower();
  // An archived session has no machine to do anything with.
  if (!power || power.need === null) return <SessionStatusBadge status={status} className={cn(className)} />;
  const canTurnOn = (power.need === 'wake' || power.need === 'start') && !power.asked;
  const busy = status.glyph === 'busy' || status.glyph === 'asking' || status.glyph === 'tending';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Status: ${status.label}`}
          className={cn('touch-target relative justify-self-start rounded-md', className)}
        >
          <SessionStatusBadge status={status} className="max-lg:border-0 max-lg:bg-transparent max-lg:p-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-72">
        <DropdownMenuLabel className="font-normal whitespace-normal wrap-anywhere">
          {status.detail}
        </DropdownMenuLabel>
        {(canTurnOn || power.canPause) && <DropdownMenuSeparator />}
        {canTurnOn && (
          <DropdownMenuItem className="pointer-coarse:min-h-11" onSelect={power.turnOn}>
            <Play aria-hidden />
            <span className="grid">
              {turnOnLabel(power)}
              <span className="text-xs text-muted-foreground">
                {power.need === 'wake' ? 'With its files, without a message' : 'Without a message'}
              </span>
            </span>
          </DropdownMenuItem>
        )}
        {power.canPause && (
          <DropdownMenuItem className="pointer-coarse:min-h-11" disabled={busy} onSelect={power.pause}>
            <Pause aria-hidden />
            <span className="grid">
              Pause now
              <span className="text-xs text-muted-foreground">
                {busy ? 'Stop the agent first.' : 'Its files are kept'}
              </span>
            </span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
