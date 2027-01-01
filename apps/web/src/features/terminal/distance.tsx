import { cn, Popover, PopoverContent, PopoverTrigger } from '@yoke/ui';
import type { Latency } from './terminal-link.ts';

/** From here on a machine is on another continent than the server, and no setting here makes it near. */
const OTHER_CONTINENT_MS = 100;

const shown = (ms: number): string => (ms < 1 ? 'below 1 ms' : `${String(Math.round(ms))} ms`);

interface DistanceProps {
  latency: Latency;
  /** What stands in front of the number, for example `Good`. */
  word?: string;
  isSlow: boolean;
  /** What a person should know about how it feels. */
  note: string;
  /** Of the part that answers on the machine. */
  answers: string;
  /** Where the details go in full screen, which shows nothing outside of it. */
  container?: HTMLElement | undefined;
  className?: string;
}

/** How long a key or a click takes to the machine and back, and where that time goes. */
export function Distance({
  latency: { totalMs, machineMs, parts },
  word,
  isSlow,
  note,
  answers,
  container,
  className,
}: DistanceProps) {
  const ms = `${String(Math.round(totalMs))} ms`;
  const text = word === undefined ? ms : `${word} · ${ms}`;
  const waiting = parts && (parts.relayMs ?? 0) + (parts.runtimeMs ?? 0);
  const rows: [string, number | null][] = [
    ['You and the server', totalMs - (machineMs ?? 0)],
    ['Server and machine', machineMs],
    [answers, parts?.answerMs ?? null],
    ['Waiting on the way', waiting],
  ];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Distance: ${text}`}
          className={cn(
            'rounded-sm text-xs tabular-nums pointer-coarse:min-h-11 pointer-coarse:min-w-11',
            isSlow ? 'text-warning' : 'text-muted-foreground',
            className,
          )}
        >
          {text}
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label="Where the time goes" container={container} className="grid gap-3">
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
          {rows.map(
            ([name, ms]) =>
              ms !== null && (
                <div key={name} className="contents">
                  <dt className="text-muted-foreground">{name}</dt>
                  <dd className="text-right tabular-nums">{shown(ms)}</dd>
                </div>
              ),
          )}
        </dl>
        <p className="text-xs text-muted-foreground">
          {machineMs !== null && machineMs >= OTHER_CONTINENT_MS
            ? 'The machine is far from the server. Sessions of a provider profile with a region near the server answer sooner.'
            : note}
        </p>
      </PopoverContent>
    </Popover>
  );
}
