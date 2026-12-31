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
  forwardRef,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
} from 'react';
import { cn } from '../lib/cn.ts';
import { withClass } from '../lib/with-class.tsx';
import { Button } from './button.tsx';

export const Tabs = withClass(RadixTabs.Root, 'grid gap-4', 'Tabs');
/** Give it an `aria-label`. */
export const TabsList = withClass(
  RadixTabs.List,
  'flex h-9 w-fit max-w-full items-center gap-1 overflow-x-auto rounded-lg bg-muted p-1 pointer-coarse:h-12',
  'TabsList',
);
export const TabsTrigger = withClass(
  RadixTabs.Trigger,
  [
    'inline-flex h-7 items-center gap-2 rounded-md px-3 text-sm font-medium whitespace-nowrap text-muted-foreground pointer-coarse:h-10',
    'transition-colors hover:text-foreground focus-visible:outline-offset-0',
    'disabled:pointer-events-none disabled:opacity-50',
    'data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs',
    '[&_svg]:size-4',
  ].join(' '),
  'TabsTrigger',
);
/** The line below the chosen tab. It goes there when another is chosen, and is simply there otherwise. */
function ActiveLine() {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const line = ref.current;
    const row = line?.parentElement;
    if (!line || !row) return;
    let last: Element | null = null;
    const put = () => {
      const tab = row.querySelector<HTMLElement>('[role=tab][data-state=active]');
      line.hidden = !tab;
      if (tab) {
        line.classList.toggle('transition-[translate,width]', last !== null && last !== tab);
        line.style.width = `${String(tab.offsetWidth)}px`;
        line.style.translate = `${String(tab.offsetLeft)}px`;
      }
      last = tab;
    };
    put();
    const choices = new MutationObserver(put);
    choices.observe(row, { subtree: true, attributeFilter: ['data-state'] });
    const sizes = new ResizeObserver(put);
    sizes.observe(row);
    return () => {
      choices.disconnect();
      sizes.disconnect();
    };
  }, []);
  return (
    <span
      ref={ref}
      aria-hidden
      hidden
      className="pointer-events-none absolute bottom-0 left-0 h-0.5 rounded-full bg-brand duration-(--duration-normal) ease-standard"
    />
  );
}

/**
 * For a few places that are always the same, each with a picture and its name, across the top of what they
 * change. Give it an `aria-label`, and a parent with `@container/tabs`: where that is narrow the names are below
 * the pictures.
 */
export function IconTabsList({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof RadixTabs.List>) {
  return (
    <RadixTabs.List
      className={cn(
        'relative flex min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]',
        'h-13 @[30rem]/tabs:h-11 @[30rem]/tabs:pointer-coarse:h-12',
        className,
      )}
      {...props}
    >
      {children}
      <ActiveLine />
    </RadixTabs.List>
  );
}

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
  const marked = mark !== false && mark !== 0;
  return (
    <RadixTabs.Trigger
      {...props}
      {...(marked && markLabel !== undefined && { 'aria-describedby': markId, title: markLabel })}
      className={cn(
        'flex min-w-fit flex-1 flex-col items-center justify-center gap-1 rounded-md px-1 text-xs font-medium whitespace-nowrap text-muted-foreground',
        '@[30rem]/tabs:flex-none @[30rem]/tabs:flex-row @[30rem]/tabs:gap-1.5 @[30rem]/tabs:px-2',
        'transition-colors hover:text-foreground focus-visible:-outline-offset-2',
        'data-[state=active]:text-foreground data-[state=active]:[&_svg]:text-brand',
        className,
      )}
    >
      <span className="relative">
        <Icon aria-hidden className="size-4" />
        {marked && <TabMark mark={mark} />}
      </span>
      {children}
      {marked && markLabel !== undefined && (
        <span id={markId} hidden>
          {markLabel}
        </span>
      )}
    </RadixTabs.Trigger>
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
                'flex size-6 items-center justify-center rounded-full border text-xs font-medium [&_svg]:size-3.5',
                active || done
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-background',
              )}
            >
              {done ? <Check /> : index + 1}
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
    <li className="group inline-flex items-center gap-1.5 pointer-coarse:[&>a]:-mx-1 pointer-coarse:[&>a]:-my-2.5 pointer-coarse:[&>a]:px-1 pointer-coarse:[&>a]:py-2.5 [&>a]:rounded-sm [&>a:hover]:text-foreground">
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
      className="@container/table relative w-full overflow-x-auto rounded-xl border border-border bg-card focus-visible:-outline-offset-2"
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
        className="-mx-1 inline-flex items-center gap-1.5 rounded-sm px-1 py-0.5 hover:text-foreground pointer-coarse:h-10"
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
