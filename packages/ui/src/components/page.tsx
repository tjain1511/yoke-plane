import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Slot } from 'radix-ui';
import {
  type ComponentPropsWithoutRef,
  createContext,
  forwardRef,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
} from 'react';
import { createPortal } from 'react-dom';
import { boxClassName } from '../lib/box.ts';
import { cn } from '../lib/cn.ts';
import { TYPE } from '../lib/type.ts';
import { InDialogContext } from '../lib/in-dialog.ts';
import { useActionBar } from './app-shell.tsx';
import { DialogFooter } from './dialog.tsx';
import { FieldRowsContext } from './field.tsx';
import type { HeadingLevel } from './layout.tsx';

/** Says once for every page that was opened from another one that its heading takes the focus. */
export const TakeFocusContext = createContext<() => boolean>(() => false);

export interface PageHeaderProps {
  title: ReactNode;
  /** One sentence. */
  description?: ReactNode;
  /** Badges, beside the title. */
  status?: ReactNode;
  /** What people come here to do, one button. On a phone it stays in view at the bottom. */
  action?: ReactNode;
  /** Everything else, before the action. */
  actions?: ReactNode;
  headingAs?: HeadingLevel;
}

/** The start of every page: what it is, in which state, and what can be done. */
export function PageHeader({
  title,
  description,
  status,
  action,
  actions,
  headingAs: Heading = 'h1',
}: PageHeaderProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const takeFocus = useContext(TakeFocusContext);
  const actionBar = useActionBar();
  const first = useRef(takeFocus);
  useEffect(() => {
    if (first.current()) heading.current?.focus({ preventScroll: true });
  }, []);
  const inBar = action && actionBar;
  return (
    <div className="mb-8 flex flex-col gap-4 max-md:mb-6 sm:flex-row sm:items-start sm:justify-between">
      <div className="grid min-w-0 max-w-2xl gap-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Heading
            ref={heading}
            tabIndex={-1}
            className={cn('min-w-0 wrap-anywhere outline-none', TYPE.page)}
          >
            {title}
          </Heading>
          {status && <div className="flex flex-wrap gap-2">{status}</div>}
        </div>
        {description && <p className="text-sm text-pretty text-muted-foreground">{description}</p>}
      </div>
      {(Boolean(actions) || Boolean(action && !inBar)) && (
        <div className="flex shrink-0 flex-wrap gap-2">
          {actions}
          {!inBar && action}
        </div>
      )}
      {inBar && createPortal(action, actionBar)}
    </div>
  );
}

export interface BackLinkProps extends ComponentPropsWithoutRef<'a'> {
  /** Renders the single child, normally a router link. Its text says where it leads. */
  asChild?: boolean;
}

/** One level up. */
export const BackLink = forwardRef<HTMLAnchorElement, BackLinkProps>(function BackLink(
  { asChild = false, className, children, ...props },
  ref,
) {
  const Element = asChild ? Slot.Root : 'a';
  return (
    <Element
      ref={ref}
      className={cn(
        'inline-flex h-8 w-fit max-w-full items-center gap-1 rounded-md pr-2 text-sm font-medium text-muted-foreground',
        'transition-colors hover:text-foreground pointer-coarse:h-11',
        className,
      )}
      {...props}
    >
      <ChevronLeft aria-hidden className="size-4 shrink-0" />
      <Slot.Slottable>{children}</Slot.Slottable>
    </Element>
  );
});

export interface SectionProps {
  title: ReactNode;
  description?: ReactNode;
  /** Belongs to this section alone, for example a small outline button. */
  action?: ReactNode;
  /** A Panel, a List or a Table; the section draws no box itself. */
  children: ReactNode;
  headingAs?: HeadingLevel;
  className?: string;
}

/** A titled part of a page. The heading stands above the box, never inside. No landmark: a page has many. */
export function Section({
  title,
  description,
  action,
  children,
  headingAs: Heading = 'h2',
  className,
}: SectionProps) {
  return (
    <section className={cn('grid grid-cols-1 gap-3', className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="grid min-w-0 max-w-2xl gap-1">
          <Heading className={cn('wrap-anywhere', TYPE.section)}>{title}</Heading>
          {description && <p className="text-sm text-pretty text-muted-foreground">{description}</p>}
        </div>
        {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** The one box of a section. Nothing inside has a box of its own: use lines, not frames. */
export function Panel({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  return <div className={cn(boxClassName, 'grid grid-cols-1 gap-5 p-5 max-sm:p-4', className)} {...props} />;
}

export interface FormSectionProps extends Omit<SectionProps, 'title'> {
  /** Left out where the title of the page says it already. */
  title?: ReactNode;
}

/**
 * Fields of a form on a page. Each has its label on the left and the control on the right, where there is
 * room. The same form in a dialog has no box and its labels on top.
 */
export function FormSection({ title, children, ...props }: FormSectionProps) {
  const inDialog = useContext(InDialogContext);
  const fields = inDialog ? (
    <div className="grid grid-cols-1 gap-5">{children}</div>
  ) : (
    <Panel className="@container/form">
      <FieldRowsContext value>
        <div className="grid grid-cols-1 gap-6">{children}</div>
      </FieldRowsContext>
    </Panel>
  );
  return title === undefined ? (
    fields
  ) : (
    <Section title={title} {...props}>
      {fields}
    </Section>
  );
}

export interface SaveBarProps {
  /** The way out first, then the button that sends the form. */
  children: ReactNode;
  /** For example that a field needs another look. */
  note?: ReactNode;
}

/** Ends every form on a page, and stays in view while the form is longer than the window. In a dialog, its footer. */
export function SaveBar({ children, note }: SaveBarProps) {
  if (useContext(InDialogContext)) {
    return (
      <>
        {note}
        <DialogFooter>{children}</DialogFooter>
      </>
    );
  }
  return (
    <div
      className={cn(
        'sticky bottom-0 z-(--z-sticky) flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-border bg-background py-3',
        // On a phone it covers the padding of the page, so that nothing shows beside or below it.
        'max-md:-mx-gutter max-md:-mb-[calc(--spacing(6)+env(safe-area-inset-bottom))] max-md:px-gutter',
        'max-md:pb-[calc(--spacing(3)+env(safe-area-inset-bottom))]',
      )}
    >
      {note && <div className="min-w-0 text-sm max-sm:w-full sm:flex-1">{note}</div>}
      <div className="flex gap-2 max-sm:w-full max-sm:[&>*]:flex-1">{children}</div>
    </div>
  );
}

export interface ListProps {
  /** Names the list. */
  label: string;
  /** ListRows. */
  children: ReactNode;
  className?: string;
}

/** Things of one kind, one row each, in one box. */
export function List({ label, children, className }: ListProps) {
  return (
    <ul aria-label={label} className={cn(boxClassName, 'divide-y divide-border overflow-hidden', className)}>
      {children}
    </ul>
  );
}

export interface ListRowProps {
  /** What it is called. A link here makes the whole row lead there. */
  title: ReactNode;
  /** Whether the title is a link. */
  linked?: boolean;
  /** Badges. The same place on every list. */
  status?: ReactNode;
  /** What it is for, in its own words. */
  description?: ReactNode;
  /** The few facts that tell it from the others, on one line. The rest is on its own page. */
  meta?: readonly ReactNode[];
  /** Buttons. */
  actions?: ReactNode;
  /** Something that needs attention, below. */
  children?: ReactNode;
  /** `p` for a title that says nothing on its own, such as the names of variables. */
  headingAs?: HeadingLevel | 'p';
  label?: string;
}

export function ListRow({
  title,
  linked = false,
  status,
  description,
  meta = [],
  actions,
  children,
  headingAs: Heading = 'h2',
  label,
}: ListRowProps) {
  const facts = meta.filter((fact) => fact !== null && fact !== undefined && fact !== false && fact !== '');
  return (
    <li
      aria-label={label}
      className={cn(
        'relative grid grid-cols-1 gap-3 px-5 py-4 max-sm:px-4',
        linked &&
          'transition-colors hover:bg-muted/50 has-[a:active]:bg-muted has-[a:focus-visible]:bg-muted/50',
      )}
    >
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-x-4 gap-y-3 sm:flex-row sm:items-center">
          <div className="grid min-w-0 flex-1 gap-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <Heading
                className={cn(
                  'min-w-0 text-sm font-medium wrap-anywhere',
                  // The whole row is the target; the link stays the only control of its own.
                  linked && '[&>a]:rounded-sm [&>a]:after:absolute [&>a]:after:inset-0',
                )}
              >
                {title}
              </Heading>
              {status && <span className="flex flex-wrap items-center gap-1.5">{status}</span>}
            </div>
            {description && <p className="line-clamp-2 text-sm wrap-anywhere">{description}</p>}
            {facts.length > 0 && (
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {facts.map((fact, index) => (
                  <Fragment key={index}>
                    {index > 0 && ' · '}
                    {fact}
                  </Fragment>
                ))}
              </p>
            )}
          </div>
          {/* Above the target of the row. */}
          {actions && <div className="relative flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
        {linked && <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
      </div>
      {children}
    </li>
  );
}

export interface Fact {
  name: string;
  value: ReactNode;
}

export interface FactsProps {
  /** Names the list. */
  label: string;
  facts: readonly Fact[];
  /** Two facts on a line where there is room. */
  wide?: boolean;
}

/** Names on the left, values on the right, at every width. */
export function Facts({ label, facts, wide = false }: FactsProps) {
  return (
    <dl
      aria-label={label}
      className={cn(
        'grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)]',
        wide && 'lg:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]',
      )}
    >
      {facts.map(({ name, value }) => (
        <Fragment key={name}>
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="min-w-0 wrap-anywhere">{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** The last section of a page: what takes something away. DangerActions, each of which asks before it acts. */
export function DangerZone({
  children,
  headingAs,
}: Pick<SectionProps, 'headingAs'> & { children: ReactNode }) {
  return (
    <Section title="Danger zone" {...(headingAs && { headingAs })}>
      <ul
        aria-label="Danger zone"
        className={cn(boxClassName, 'divide-y divide-border border-destructive/25')}
      >
        {children}
      </ul>
    </Section>
  );
}

export interface DangerActionProps {
  title: ReactNode;
  /** What happens, and what stays. */
  description: ReactNode;
  /** The button. */
  children: ReactNode;
}

export function DangerAction({ title, description, children }: DangerActionProps) {
  return (
    <li className="flex flex-col gap-3 px-5 py-4 max-sm:px-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="grid min-w-0 gap-0.5">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="shrink-0 max-sm:[&>*]:w-full">{children}</div>
    </li>
  );
}
