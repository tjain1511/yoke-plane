import { useEffect, useState } from 'react';
import { cn } from '../lib/cn.ts';
import { useChange } from '../lib/use-change.ts';

export interface LiveValueProps {
  /** A number in words, such as "42% used". */
  children: string;
  className?: string;
}

/** A value that changes while somebody looks at it: the new one rises into the place of the old one. */
export function LiveValue({ children, className }: LiveValueProps) {
  const isNew = useChange(children)['data-changed'] !== undefined;
  return (
    <span className={cn('tabular-nums', className)}>
      <span key={children} className={cn(isNew && 'inline-block animate-tick-in')}>
        {children}
      </span>
    </span>
  );
}

/** In milliseconds. What is quicker needs no sign that it goes on. */
const LONG = 300;

/** A thin line at the upper edge of the window while `active`, but not for what is quick. The page says it in words. */
export function ProgressLine({ active, after = LONG }: { active: boolean; after?: number }) {
  const [isLong, setIsLong] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      setIsLong(true);
    }, after);
    return () => {
      clearTimeout(timer);
      setIsLong(false);
    };
  }, [active, after]);
  return isLong ? <div aria-hidden data-progress-line className="progress-line animate-fade-in" /> : null;
}
