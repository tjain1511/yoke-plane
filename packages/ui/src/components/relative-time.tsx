import { useEffect, useState } from 'react';

const UNITS = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
] as const;

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const exact = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'medium' });

export function formatRelative(value: string | number, now: number): string {
  const offset = new Date(value).getTime() - now;
  for (const [unit, size] of UNITS) {
    if (Math.abs(offset) >= size) return relative.format(Math.trunc(offset / size), unit);
  }
  return 'just now';
}

export interface RelativeTimeProps {
  /** An ISO timestamp from the API, or epoch milliseconds. */
  value: string | number;
  className?: string;
}

/** "5 minutes ago", kept current, with the exact time as a tooltip and for machines. */
export function RelativeTime({ value, className }: RelativeTimeProps) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return (
    <time
      dateTime={typeof value === 'string' ? value : new Date(value).toISOString()}
      title={exact.format(new Date(value))}
      className={className}
    >
      {formatRelative(value, now)}
    </time>
  );
}
