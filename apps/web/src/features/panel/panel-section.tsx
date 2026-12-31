import { type ReactNode, useId } from 'react';
import { Count } from './panel-row.tsx';

interface PanelSectionProps {
  title: string;
  /** How many there are in it. */
  count?: number | undefined;
  /** At the end of the line with the title. */
  action?: ReactNode;
  children: ReactNode;
}

/** One group of a tab of the session panel. Leave it out when it would be empty. */
export function PanelSection({ title, count, action, children }: PanelSectionProps) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="grid grid-cols-1 gap-2 border-t border-border px-4 py-4 text-sm first:border-t-0"
    >
      <div className="flex min-h-5 min-w-0 items-center gap-2">
        <h3 id={headingId} className="min-w-0 truncate text-xs font-semibold" title={title}>
          {title}
        </h3>
        {count !== undefined && <Count>{count}</Count>}
        {action !== undefined && <div className="ml-auto shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}
