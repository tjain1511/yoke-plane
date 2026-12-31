import { cn, LiveValue } from '@yoke/ui';

export interface MeterProps {
  label: string;
  value: number;
  /** Null: there is no limit, so there is nothing to fill. */
  limit: number | null;
  /** The amounts in words, for example "12 of 40 hours". Shown, and read out as the value. */
  text: string;
  hint?: string;
}

/** How much of a limit is used. The words say it too, so the colour is never alone. */
export function Meter({ label, value, limit, text, hint }: MeterProps) {
  const share = limit === null ? null : limit === 0 ? 1 : Math.min(1, value / limit);
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-sm font-medium">{label}</span>
        <LiveValue className="text-sm">{text}</LiveValue>
      </div>
      {share !== null && limit !== null && (
        <div
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={Math.max(limit, 1)}
          aria-valuenow={Math.min(value, Math.max(limit, 1))}
          aria-valuetext={text}
          className="h-2 overflow-hidden rounded-full bg-accent"
        >
          <div
            className={cn(
              'h-full rounded-full transition-[transform,background-color] duration-(--duration-slow)',
              share >= 1 ? 'bg-destructive' : share >= 0.8 ? 'bg-warning' : 'bg-primary',
            )}
            style={{ transform: `translateX(${String((share - 1) * 100)}%)` }}
          />
        </div>
      )}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
