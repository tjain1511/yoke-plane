import { type ReactNode, useId } from 'react';

interface PanelSectionProps {
  title: string;
  /** At the end of the line with the title. */
  action?: ReactNode;
  children: ReactNode;
}

/** One group of a tab of the session panel. Leave it out when it would be empty. */
export function PanelSection({ title, action, children }: PanelSectionProps) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="grid grid-cols-1 gap-3 border-t border-border p-4 text-sm first:border-t-0"
    >
      <div className="flex min-h-5 items-center justify-between gap-4">
        <h3 id={headingId} className="text-xs font-medium text-muted-foreground">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}
