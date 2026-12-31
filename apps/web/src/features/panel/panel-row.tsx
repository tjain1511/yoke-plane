import { cn } from '@yoke/ui';
import { ChevronRight, type LucideIcon, TriangleAlert } from 'lucide-react';
import { type ReactNode, useId } from 'react';

/** The size of every line of the overview, whether it opens or not. */
const LINE = 'flex min-h-9 min-w-0 items-center gap-2 text-left pointer-coarse:min-h-10';

/** How many, where the panel has more than one of something. */
export const Count = ({ children }: { children: number }) => (
  <span className="min-w-5 shrink-0 rounded-full bg-border/60 px-1.5 text-center text-xs leading-5 text-muted-foreground tabular-nums dark:bg-muted">
    {children}
  </span>
);

/** A fact: what it is, and what it is here. */
export function PanelRow({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={LINE}>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="shrink-0">{label}</span>
      <span className="min-w-0 flex-1 truncate text-right text-muted-foreground">{children}</span>
    </div>
  );
}

/** What whoever shows a row decides about it. */
export interface RowState {
  /** Of the button, for whoever leads the focus to it. */
  id?: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** As many as fit, the rest is cut off. */
export const namesOf = (names: readonly string[]) => names.join(', ');

interface ExpandableRowProps extends RowState {
  /** Without one, the arrow is in its place. */
  icon?: LucideIcon;
  label: string;
  /** What is in it, as far as there is room. */
  summary?: ReactNode;
  /** How many. One needs no number. */
  count?: number;
  /** Why somebody should look at it, or null. */
  problem?: string | null;
  children: ReactNode;
}

/** A line that opens in place and shows everything there is about it. */
export function ExpandableRow({
  id,
  icon: Icon,
  label,
  summary,
  count = 0,
  problem = null,
  open,
  onOpenChange,
  children,
}: ExpandableRowProps) {
  const labelId = useId();
  const contentId = useId();
  const chevron = (
    <ChevronRight
      aria-hidden
      className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')}
    />
  );
  return (
    <div className="grid min-w-0 grid-cols-1">
      <h4>
        <button
          id={id}
          type="button"
          aria-expanded={open}
          aria-controls={open ? contentId : undefined}
          className={cn(
            LINE,
            '-mx-2 w-[calc(100%+--spacing(4))] rounded-md px-2 transition-colors hover:bg-accent focus-visible:-outline-offset-2',
          )}
          onClick={() => {
            onOpenChange(!open);
          }}
        >
          {Icon ? <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : chevron}
          <span id={labelId} className="shrink-0">
            {label}
          </span>
          <span
            aria-hidden={open}
            className="flex min-w-0 flex-1 items-center justify-end gap-2 text-muted-foreground"
          >
            {problem !== null && (
              <span title={problem} className="shrink-0 text-warning">
                <TriangleAlert aria-hidden className="size-4" />
                <span className="sr-only">{problem}. </span>
              </span>
            )}
            {!open && summary !== undefined && (
              <span className="min-w-0 truncate">
                <span className="sr-only">: </span>
                {summary}
              </span>
            )}
            {count > 1 && <Count>{count}</Count>}
          </span>
          {Icon && chevron}
        </button>
      </h4>
      {open && (
        <div
          id={contentId}
          role="group"
          aria-labelledby={labelId}
          className="grid grid-cols-1 gap-3 pt-2 pb-4 pl-6"
        >
          {children}
        </div>
      )}
    </div>
  );
}
