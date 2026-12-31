import { cva } from 'class-variance-authority';
import { CircleAlert, CircleCheck, Info, type LucideIcon, RotateCw, TriangleAlert } from 'lucide-react';
import { Progress as RadixProgress } from 'radix-ui';
import type { ReactNode } from 'react';
import { BrandMark } from '../brand/brand.tsx';
import { cn } from '../lib/cn.ts';
import { Button } from './button.tsx';
import type { HeadingLevel } from './layout.tsx';

export type FeedbackVariant = 'info' | 'success' | 'warning' | 'destructive';

export const FEEDBACK_ICONS: Record<FeedbackVariant, LucideIcon> = {
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  destructive: CircleAlert,
};

const alertVariants = cva('flex items-start gap-3 rounded-lg border p-4 text-sm shadow-xs max-sm:flex-wrap', {
  variants: {
    variant: {
      info: 'border-info/25 bg-info/5 [&>svg]:text-info',
      success: 'border-success/25 bg-success/5 [&>svg]:text-success',
      warning: 'border-warning/25 bg-warning/5 [&>svg]:text-warning',
      destructive: 'border-destructive/25 bg-destructive/5 [&>svg]:text-destructive',
    },
  },
});

export interface AlertProps {
  variant?: FeedbackVariant;
  title: ReactNode;
  children?: ReactNode;
  /** For example a small outline button. */
  action?: ReactNode;
  className?: string;
}

/** A message in the page. Warnings and errors interrupt a screen reader; the others wait. */
export function Alert({ variant = 'info', title, children, action, className }: AlertProps) {
  const Icon = FEEDBACK_ICONS[variant];
  const urgent = variant === 'warning' || variant === 'destructive';
  return (
    <div role={urgent ? 'alert' : 'status'} className={cn(alertVariants({ variant }), className)}>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="grid min-w-0 flex-1 gap-1">
        <p className="font-medium">{title}</p>
        {children && <div className="text-muted-foreground">{children}</div>}
      </div>
      {/* On a phone below the text, which needs the width. */}
      {action && <div className="shrink-0 max-sm:basis-full max-sm:pl-7">{action}</div>}
    </div>
  );
}

export interface EmptyStateProps {
  title: ReactNode;
  description?: ReactNode;
  icon?: LucideIcon;
  /** The quiet symbol instead of an icon, for the first look at a main list. Not for problems. */
  brand?: boolean;
  action?: ReactNode;
  headingAs?: HeadingLevel;
  className?: string;
}

const placeholderClassName =
  'flex flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-border px-6 py-12 text-center';

export function EmptyState({
  title,
  description,
  icon: Icon,
  brand = false,
  action,
  headingAs: Heading = 'h3',
  className,
}: EmptyStateProps) {
  return (
    <div className={cn(placeholderClassName, className)}>
      {brand && <BrandMark size="xl" variant="mono" className="text-muted-foreground/40" />}
      {Icon && (
        <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
          <Icon aria-hidden className="size-5" />
        </div>
      )}
      <div className="grid max-w-sm gap-1.5">
        <Heading className="text-base font-semibold">{title}</Heading>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export interface ErrorStateProps {
  title?: ReactNode;
  /** Say what happened and what to do; never a stack trace. */
  message: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
  headingAs?: HeadingLevel;
  className?: string;
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
  retrying = false,
  headingAs: Heading = 'h3',
  className,
}: ErrorStateProps) {
  return (
    <div role="alert" className={cn(placeholderClassName, className)}>
      <div className="flex size-10 items-center justify-center rounded-lg border border-destructive/25 bg-destructive/10 text-destructive">
        <CircleAlert aria-hidden className="size-5" />
      </div>
      <div className="grid max-w-sm gap-1.5">
        <Heading className="text-base font-semibold">{title}</Heading>
        <p className="text-sm text-muted-foreground">{message}</p>
      </div>
      {onRetry && (
        <Button variant="outline" loading={retrying} onClick={onRetry}>
          {!retrying && <RotateCw aria-hidden />}
          Try again
        </Button>
      )}
    </div>
  );
}

export interface ProgressProps {
  label: string;
  /** 0 to 100, or `null` when the amount is unknown. */
  value: number | null;
  className?: string;
}

export function Progress({ label, value, className }: ProgressProps) {
  const percent = value === null ? null : Math.min(100, Math.max(0, value));
  return (
    <RadixProgress.Root
      aria-label={label}
      value={percent}
      className={cn('h-2 w-full overflow-hidden rounded-full bg-accent', className)}
    >
      <RadixProgress.Indicator
        className={cn(
          'h-full rounded-full bg-primary transition-transform duration-(--duration-slow)',
          percent === null ? 'w-1/3 animate-skeleton' : 'w-full',
        )}
        // Moved instead of made wider, which would lay out the page again in every frame.
        style={percent === null ? undefined : { transform: `translateX(${String(percent - 100)}%)` }}
      />
    </RadixProgress.Root>
  );
}
