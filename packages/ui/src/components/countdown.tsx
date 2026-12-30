import { Clock } from 'lucide-react';
import { useEffect, useEffectEvent, useState } from 'react';
import { cn } from '../lib/cn.ts';

export interface CountdownProps {
  /** An ISO timestamp from the API, or epoch milliseconds. */
  deadline: string | number;
  /** What ends, for example "Machine expires in". */
  label: string;
  /** At or below this much time left it turns into a warning. Defaults to 5 minutes. */
  warnBelowMs?: number;
  /** Shown once the deadline has passed. */
  expiredLabel?: string;
  onExpire?: () => void;
  /** The clock, for tests and for correcting a skewed browser clock. */
  now?: () => number;
  className?: string;
}

const MINUTE_MS = 60_000;
const DAY_S = 86_400;

/** `1:02:03` below two days, then `6d 23h`, where seconds would only distract. */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  if (total >= 2 * DAY_S) {
    return `${String(Math.floor(total / DAY_S))}d ${String(Math.floor((total % DAY_S) / 3600))}h`;
  }
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const twoDigits = (value: number) => String(value).padStart(2, '0');
  const tail = `${twoDigits(minutes)}:${twoDigits(total % 60)}`;
  return hours > 0 ? `${String(hours)}:${tail}` : tail;
}

export function Countdown({
  deadline,
  label,
  warnBelowMs = 5 * MINUTE_MS,
  expiredLabel = 'Expired',
  onExpire,
  now = Date.now,
  className,
}: CountdownProps) {
  const [currentMs, setCurrentMs] = useState(now);
  const remaining = new Date(deadline).getTime() - currentMs;
  const expired = remaining <= 0;
  const warning = remaining <= warnBelowMs;

  const tick = useEffectEvent(() => {
    setCurrentMs(now());
  });
  const notifyExpired = useEffectEvent(() => {
    onExpire?.();
  });

  useEffect(() => {
    // Keeps running after expiry, because activity can move the deadline.
    const timer = setInterval(() => {
      tick();
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (expired) notifyExpired();
  }, [expired]);

  // The visible clock is silent. This text changes only at thresholds, so it is announced only there.
  const minutesLeft = Math.ceil(
    Math.min(warnBelowMs, remaining <= MINUTE_MS ? MINUTE_MS : Infinity) / MINUTE_MS,
  );
  const announcement = expired
    ? expiredLabel
    : warning
      ? `${label} less than ${minutesLeft === 1 ? '1 minute' : `${String(minutesLeft)} minutes`}`
      : '';

  return (
    <span
      data-warning={warning}
      className={cn(
        'inline-flex items-center gap-1.5 text-sm text-muted-foreground',
        warning && 'font-medium text-warning',
        expired && 'text-destructive',
        className,
      )}
    >
      <Clock aria-hidden className="size-4 shrink-0" />
      {expired ? (
        <span>{expiredLabel}</span>
      ) : (
        <span>
          {label}{' '}
          <span role="timer" aria-label={label} className="font-mono tabular-nums">
            {formatRemaining(remaining)}
          </span>
        </span>
      )}
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </span>
  );
}
