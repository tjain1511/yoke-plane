import { cn } from '../lib/cn.ts';

export interface BusyMarkProps {
  /** 16 pixels without it. */
  className?: string;
}

/**
 * Three tiles that hop in turn, in the colour of the text: the one small mark of a wait. Decorative, so put
 * words beside it, or use `Spinner`. It stands still for people who asked for less motion.
 */
export function BusyMark({ className }: BusyMarkProps) {
  return (
    <span aria-hidden className={cn('busy-mark size-4', className)}>
      <span className="busy-tile" />
      <span className="busy-tile" />
      <span className="busy-tile" />
    </span>
  );
}

export interface SpinnerProps extends BusyMarkProps {
  /** Announced to screen readers. Pass `null` when nearby text already says it. */
  label?: string | null;
}

/** The mark with a name for screen readers, for a place that has no room for words. */
export function Spinner({ label = 'Loading', className }: SpinnerProps) {
  if (label === null) return <BusyMark {...(className !== undefined && { className })} />;
  return (
    <span role="status" className="inline-flex">
      <BusyMark {...(className !== undefined && { className })} />
      <span className="sr-only">{label}</span>
    </span>
  );
}
