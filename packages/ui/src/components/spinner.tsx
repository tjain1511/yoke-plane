import { LoaderCircle } from 'lucide-react';
import { cn } from '../lib/cn.ts';

export interface SpinnerProps {
  /** Announced to screen readers. Pass `null` when nearby text already says it. */
  label?: string | null;
  className?: string;
}

export function Spinner({ label = 'Loading', className }: SpinnerProps) {
  const icon = <LoaderCircle aria-hidden className={cn('size-4 animate-spin', className)} />;
  if (label === null) return icon;
  return (
    <span role="status" className="inline-flex">
      {icon}
      <span className="sr-only">{label}</span>
    </span>
  );
}
