import { cn } from '../lib/cn.ts';

export interface StatusTextProps {
  children: string;
  className?: string;
}

/**
 * The words beside a `StatusGlyph`, with a soft light that goes over them while something goes on. Leave it
 * out once that is over, or waits for a person. For screen readers, and for people who asked for less motion,
 * it is plain text; see styles/status-text.css.
 */
export function StatusText({ children, className }: StatusTextProps) {
  return (
    <span className={cn('status-text', className)}>
      {children}
      <span aria-hidden className="status-text-light">
        <span className="status-text-window" data-text={children} />
      </span>
    </span>
  );
}
