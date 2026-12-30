import { type ReactNode, useId } from 'react';

/** A titled part of what opens from a control below the composer. */
export function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <div role="group" aria-labelledby={titleId} className="grid gap-3">
      <div className="grid gap-1">
        <p id={titleId} className="text-sm leading-none font-medium">
          {title}
        </p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </div>
  );
}
