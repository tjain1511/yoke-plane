import { type ReactNode, useId } from 'react';

/** One group of the details of a session. Leave it out when it would be empty. */
export function DetailsSection({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="grid grid-cols-1 gap-3 border-t border-border p-4 text-sm first:border-t-0"
    >
      <h2 id={headingId} className="text-xs font-medium text-muted-foreground">
        {title}
      </h2>
      {children}
    </section>
  );
}
