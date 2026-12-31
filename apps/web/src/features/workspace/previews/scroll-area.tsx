import { cn } from '@yoke/ui';
import type { ReactNode } from 'react';

/** What is read by scrolling, also with the keyboard. */
export const Scrolled = ({
  path,
  className,
  children,
}: {
  path: string;
  className?: string;
  children: ReactNode;
}) => (
  <div
    role="group"
    aria-label={`Preview of ${path}`}
    tabIndex={0}
    className={cn(
      'min-h-0 flex-1 overflow-auto overscroll-contain focus-visible:-outline-offset-2',
      className,
    )}
  >
    {children}
  </div>
);
