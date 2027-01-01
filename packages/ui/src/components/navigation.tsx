import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  type LucideIcon,
} from 'lucide-react';
import { Tabs as RadixTabs } from 'radix-ui';
import {
  type ComponentPropsWithoutRef,
  type ComponentRef,
  forwardRef,
  type ReactNode,
  useId,
  useRef,
} from 'react';
import { cn } from '../lib/cn.ts';
import { withClass } from '../lib/with-class.tsx';
import { Button } from './button.tsx';
import { Tooltip } from './popover.tsx';
import { SlidingMark } from './sliding-mark.tsx';

/** What a row of choices lies in. The chosen one lies on a SlidingMark. */
const trackClassName = 'relative isolate flex w-fit max-w-full items-center gap-1 rounded-lg bg-muted p-1';

export const Tabs = withClass(RadixTabs.Root, 'grid gap-4', 'Tabs');
/** Give it an `aria-label`. */
export const TabsList = forwardRef<
  ComponentRef<typeof RadixTabs.List>,
  ComponentPropsWithoutRef<typeof RadixTabs.List>
>(function TabsList({ className, children, ...props }, ref) {
  return (
    <RadixTabs.List
      ref={ref}
      className={cn(trackClassName, 'h-9 overflow-x-auto pointer-coarse:h-13', className)}
      {...props}
    >
      <SlidingMark of="[role=tab][data-state=active]" />
      {children}
    </RadixTabs.List>
  );
});
export const TabsTrigger = withClass(
  RadixTabs.Trigger,
  [
    'inline-flex h-7 items-center gap-2 rounded-md px-3 text-sm font-medium whitespace-nowrap text-muted-foreground pointer-coarse:h-11',
    'transition-colors hover:text-foreground focus-visible:outline-offset-0',
    'disabled:pointer-events-none disabled:opacity-50',
    'data-[state=active]:text-foreground',
    '[&_svg]:size-4',
  ].join(' '),
  'TabsTrigger',
);
/**
 * For a few places that are always the same, each with a picture beside its name, in one line across the top of
 * what they change. Give it an `aria-label`, and a parent with `@container/tabs` and a border below it. Where
 * that is narrow only the chosen one keeps its name, and the others say theirs in a tooltip.
 */
export const IconTabsList = forwardRef<
  ComponentRef<typeof RadixTabs.List>,
  ComponentPropsWithoutRef<typeof RadixTabs.List>
>(function IconTabsList({ className, children, ...props }, ref) {
  return (
    <RadixTabs.List
      ref={ref}
      className={cn(
        'relative isolate flex h-10 min-w-0 items-center gap-0.5 pointer-coarse:h-13 pointer-coarse:gap-0',
        className,
      )}
      {...props}
    >
      <SlidingMark line of="[role=tab][data-state=active]" />
      {children}
    </RadixTabs.List>
  );
});

/** A tooltip around a tab has a `data-state` too, which must not replace the one of the tab. */
const StatefulTab = forwardRef<
  ComponentRef<typeof RadixTabs.Trigger>,
  ComponentPropsWithoutRef<typeof RadixTabs.Trigger> & { 'data-state'?: string }
>(function StatefulTab({ 'data-state': _, ...props }, ref) {
  return <RadixTabs.Trigger ref={ref} {...props} />;
});

export interface IconTabsTriggerProps extends ComponentPropsWithoutRef<typeof RadixTabs.Trigger> {
  icon: LucideIcon;
  /** Its name. */
  children: string;
  /** Something there wants to be seen: a number, or `true` for a dot. */
  mark?: number | boolean | undefined;
  /** What the mark means, for those who do not see it. */
  markLabel?: string | undefined;
}

export function IconTabsTrigger({
  icon: Icon,
  children,
  mark = false,
  markLabel,
  className,
  ...props
}: IconTabsTriggerProps) {
  const markId = useId();
  const nameRef = useRef<HTMLSpanElement>(null);
  const meaning = mark !== false && mark !== 0 ? markLabel : undefined;
  return (
    <Tooltip
      side="bottom"
      content={meaning === undefined ? children : `${children}: ${meaning}`}
      // What the mark of the open tab means is below it. A sheet that opens has the focus there, too.
      isNeeded={() => {
        const name = nameRef.current;
        if (name?.closest('[role=tab]')?.getAttribute('aria-selected') === 'true') return false;
        // A name that is only there for screen readers is one pixel wide.
        return meaning !== undefined || (name?.offsetWidth ?? 0) <= 1;
      }}
    >
      <StatefulTab
        {...props}
        {...(meaning !== undefined && { 'aria-describedby': markId })}
        className={cn(
          'group/tab flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium whitespace-nowrap text-muted-foreground',
          'pointer-coarse:h-11 pointer-coarse:min-w-11 pointer-coarse:px-1',
          'transition-colors hover:text-foreground focus-visible:-outline-offset-2',
          'data-[state=active]:shrink data-[state=active]:text-foreground',
          className,
        )}
      >
        <span className="relative shrink-0">
          <Icon aria-hidden className="size-4" />
          {mark !== false && mark !== 0 && <TabMark mark={mark} />}
        </span>
        <span ref={nameRef} className="truncate @max-[24rem]/tabs:group-data-[state=inactive]/tab:sr-only">
          {children}
        </span>
        {meaning !== undefined && (
          <span id={markId} hidden>
            {meaning}
          </span>
        )}
      </StatefulTab>
    </Tooltip>
  );
}

/** At the corner of a picture. What it means has to be said in words beside it. */
export const TabMark = ({ mark }: { mark: number | true }) => (
  <span
    aria-hidden
    className={cn(
      'absolute rounded-full bg-brand text-brand-foreground',
      mark === true
        ? '-top-0.5 -right-1 size-2'
        : '-top-1.5 left-2.5 min-w-4 px-1 text-center text-[0.625rem] leading-4 tabular-nums',
    )}
  >
    {mark === true ? null : mark}
  </span>
);
export const TabsContent = withClass(RadixTabs.Content, 'rounded-md', 'TabsContent');

export interface SegmentsProps<T extends string> {
  /** Names the group. */
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}

/** One of a few, such as a filter. Looks like Tabs, but changes what one page shows, so these are toggle buttons. */
export function Segments<T extends string>({ label, value, options, onChange }: SegmentsProps<T>) {
  return (
    <div role="group" aria-label={label} className={cn(trackClassName, 'h-9 pointer-coarse:h-13')}>
      <SlidingMark of="[aria-pressed=true]" />
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === value}
          className={cn(
            'inline-flex h-7 items-center rounded-md px-3 text-xs font-medium whitespace-nowrap select-none pointer-coarse:h-11 pointer-coarse:text-sm',
            'text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-offset-0 aria-pressed:text-foreground',
          )}
          onClick={() => {
            onChange(option);
          }}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export interface StepperProps {
  /** Names the list. */
  label: string;
  steps: readonly string[];
  /** Index of the step in progress. Past the end when all are done. */
  current: number;
}

/** Where someone is in a flow of a few steps. It does not navigate. */
export function Stepper({ label, steps, current }: StepperProps) {
  return (
    <ol aria-label={label} className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm max-sm:gap-x-1">
      {steps.map((step, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <li
            key={step}
            {...(active && { 'aria-current': 'step' as const })}
            className={cn(
              'group flex items-center gap-2 max-sm:gap-1',
              active ? 'font-medium text-foreground' : 'text-muted-foreground',
            )}
          >
            <span
              aria-hidden
              className={cn(
                'flex size-6 items-center justify-center rounded-full border text-xs font-medium transition-colors [&_svg]:size-3.5',
                active || done
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-background',
              )}
            >
              {done ? <Check className="animate-mark-in" /> : index + 1}
            </span>
            {/* On a phone only the step in progress has room for its name. */}
            <span className={cn(!active && 'max-sm:sr-only')}>{step}</span>
            {done && <span className="sr-only">, done</span>}
            <span
              aria-hidden
              className="ml-1 h-px w-6 bg-border group-last:hidden max-sm:ml-0 max-sm:w-1.5"
            />
          </li>
        );
      })}
    </ol>
  );
}

export interface BreadcrumbProps {
  /** BreadcrumbItems. */
  children: ReactNode;
  /** Names the navigation landmark. */
  label?: string;
  className?: string;
}

export function Breadcrumb({ children, label = 'Breadcrumb', className }: BreadcrumbProps) {
  return (
    <nav aria-label={label} className={className}>
      <ol className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">{children}</ol>
    </nav>
  );
}

export interface BreadcrumbItemProps {
  /** A link, or text for the current page. */
  children: ReactNode;
  current?: boolean;
}

export function BreadcrumbItem({ children, current = false }: BreadcrumbItemProps) {
  return (
    <li className="group inline-flex items-center gap-1.5 pointer-coarse:[&>a]:-mx-1 pointer-coarse:[&>a]:-my-3 pointer-coarse:[&>a]:px-1 pointer-coarse:[&>a]:py-3 [&>a]:rounded-sm [&>a:hover]:text-foreground">
      {current ? (
        <span aria-current="page" className="font-medium text-foreground">
          {children}
        </span>
      ) : (
        children
      )}
      <ChevronRight aria-hidden className="size-3.5 group-last:hidden" />
    </li>
  );
}

export interface TableProps extends ComponentPropsWithoutRef<'table'> {
  /** Names the table and its scroll region. */
  label: string;
}

/**
 * Where it is narrow, every row is a block of lines, each with the `label` of its TableCell in front.
 * In between it scrolls sideways when it does not fit; the region takes focus so the keyboard can scroll it.
 */
export const Table = forwardRef<HTMLTableElement, TableProps>(function Table(
  { label, className, ...props },
  ref,
) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      // Relative, so that hidden text for screen readers in a far column does not widen the page.
      className="@container/table relative w-full overflow-x-auto rounded-xl border border-border bg-card shadow-xs focus-visible:-outline-offset-2"
    >
      <table
        ref={ref}
        aria-label={label}
        className={cn('w-full text-sm @max-xl/table:block', className)}
        {...props}
      />
    </div>
  );
});
export const TableHeader = withClass(
  'thead',
  // The lines of a narrow table have the names of the columns themselves.
  'bg-muted/50 @max-xl/table:hidden',
  'TableHeader',
);
export const TableBody = withClass('tbody', '[&>tr:last-child]:border-b-0 @max-xl/table:block', 'TableBody');
export const TableRow = withClass(
  'tr',
  [
    'border-b border-border transition-colors aria-selected:bg-accent [tbody>&]:hover:bg-muted/50',
    '@max-xl/table:relative @max-xl/table:flex @max-xl/table:flex-col @max-xl/table:gap-1.5 @max-xl/table:px-4 @max-xl/table:py-3.5',
  ].join(' '),
  'TableRow',
);
const headClassName = 'h-10 px-4 text-left text-xs font-medium whitespace-nowrap text-muted-foreground';
export const TableHead = withClass('th', headClassName, 'TableHead');

export interface TableCellProps extends ComponentPropsWithoutRef<'td'> {
  /** The name of the column, shown in front where the table is narrow. Leave it out for what names the row. */
  label?: string;
}

export const TableCell = forwardRef<HTMLTableCellElement, TableCellProps>(function TableCell(
  { label, className, children, ...props },
  ref,
) {
  return (
    <td
      ref={ref}
      data-label={label}
      className={cn(
        'px-4 py-3 align-middle',
        '@max-xl/table:block @max-xl/table:w-auto @max-xl/table:min-w-0 @max-xl/table:p-0',
        '@max-xl/table:wrap-anywhere @max-xl/table:whitespace-normal',
        label !== undefined && [
          '@max-xl/table:flex @max-xl/table:items-center @max-xl/table:justify-between @max-xl/table:gap-4',
          '@max-xl/table:before:shrink-0 @max-xl/table:before:text-muted-foreground',
          '@max-xl/table:before:content-[attr(data-label)]',
        ],
        className,
      )}
      {...props}
    >
      {/* One box for everything in the cell, so that it does not spread over the line. */}
      {label === undefined ? (
        children
      ) : (
        <div className="contents @max-xl/table:block @max-xl/table:min-w-0 @max-xl/table:text-right">
          {children}
        </div>
      )}
    </td>
  );
});

export type SortDirection = 'ascending' | 'descending';

export interface TableSortHeadProps {
  children: ReactNode;
  /** `null` when the table is sorted by another column. */
  direction: SortDirection | null;
  /** Receives the direction to sort by next. */
  onSort: (next: SortDirection) => void;
  className?: string;
}

export function TableSortHead({ children, direction, onSort, className }: TableSortHeadProps) {
  const Icon = direction === null ? ArrowUpDown : direction === 'ascending' ? ArrowUp : ArrowDown;
  return (
    <th scope="col" aria-sort={direction ?? 'none'} className={cn(headClassName, className)}>
      <button
        type="button"
        className="-mx-1 inline-flex items-center gap-1.5 rounded-sm px-1 py-0.5 hover:text-foreground pointer-coarse:h-11"
        onClick={() => {
          onSort(direction === 'ascending' ? 'descending' : 'ascending');
        }}
      >
        {children}
        <Icon aria-hidden className={cn('size-3.5', direction !== null && 'text-foreground')} />
      </button>
    </th>
  );
}

/** The only body row when there is nothing to list. */
export function TableEmpty({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return (
    <tr className="@max-xl/table:block">
      <td
        colSpan={colSpan}
        className="px-4 py-12 text-center text-muted-foreground @max-xl/table:block @max-xl/table:py-8"
      >
        {children}
      </td>
    </tr>
  );
}

export interface PaginationProps {
  /** Omit when there is no such page. */
  onPrevious?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  /** Names the navigation landmark. */
  label?: string;
  /** For example "Showing 1 to 50". */
  children?: ReactNode;
  className?: string;
}

/** For cursor-paged lists, which know only their neighbours. */
export function Pagination({
  onPrevious,
  onNext,
  label = 'Pagination',
  children,
  className,
}: PaginationProps) {
  return (
    <nav aria-label={label} className={cn('flex items-center justify-between gap-4', className)}>
      <div className="text-xs text-muted-foreground">{children}</div>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={!onPrevious} onClick={onPrevious}>
          <ChevronLeft aria-hidden />
          Previous
        </Button>
        <Button variant="outline" size="sm" disabled={!onNext} onClick={onNext}>
          Next
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </nav>
  );
}
