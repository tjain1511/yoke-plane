import { cva, type VariantProps } from 'class-variance-authority';
import { Check, X } from 'lucide-react';
import { Slot } from 'radix-ui';
import { type ComponentPropsWithoutRef, forwardRef, type MouseEvent } from 'react';
import { cn } from '../lib/cn.ts';
import type { Outcome } from '../lib/use-outcome.ts';
import { Spinner } from './spinner.tsx';

/** Under a finger every size is at least 44 px high, whatever a `className` says for a mouse. */
export const buttonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-md font-medium whitespace-nowrap select-none',
    // The press answers at once and lets go softly.
    'transition-[color,background-color,border-color,opacity,scale] not-aria-disabled:active:scale-[0.97] active:duration-0',
    'disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-default aria-disabled:opacity-50',
    '[&_svg]:pointer-events-none [&_svg]:shrink-0',
  ],
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90 active:bg-primary/85',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/70 active:bg-accent',
        outline:
          'border border-border bg-raised text-foreground shadow-xs hover:bg-accent hover:text-accent-foreground active:bg-accent',
        ghost: 'text-foreground hover:bg-accent hover:text-accent-foreground active:bg-accent',
        destructive:
          'bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90 active:bg-destructive/85',
        link: 'text-foreground underline underline-offset-4 hover:decoration-2',
      },
      size: {
        sm: 'h-8 px-3 text-xs pointer-coarse:h-11 pointer-coarse:text-sm [&_svg]:size-3.5',
        md: 'h-9 px-4 text-sm pointer-coarse:h-11 [&_svg]:size-4',
        lg: 'h-11 px-6 text-base [&_svg]:size-5',
        icon: 'size-9 text-sm pointer-coarse:size-11 [&_svg]:size-4',
      },
    },
    defaultVariants: { variant: 'default', size: 'md' },
  },
);

export interface ButtonProps extends ComponentPropsWithoutRef<'button'>, VariantProps<typeof buttonVariants> {
  /** Shows a spinner and ignores clicks. The button keeps focus, unlike with `disabled`. */
  loading?: boolean;
  /** How it went, in place of its icon for a moment. From `useOutcome`. Say it in words too, where it failed. */
  outcome?: Outcome | null;
  /** Renders the single child (for example a router link) with the button's look. */
  asChild?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant,
    size,
    loading = false,
    outcome = null,
    asChild = false,
    className,
    children,
    onClick,
    type,
    ...props
  },
  ref,
) {
  const Element = asChild ? Slot.Root : 'button';
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (loading) {
      // Also stops a submit button from submitting its form twice.
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onClick?.(event);
  };
  return (
    <Element
      ref={ref}
      {...(asChild ? {} : { type: type ?? 'button' })}
      {...(loading && { 'aria-busy': true, 'aria-disabled': true })}
      className={cn(buttonVariants({ variant, size }), className)}
      onClick={handleClick}
      {...props}
    >
      {loading && <Spinner label={null} />}
      {!loading && outcome !== null && <OutcomeMark outcome={outcome} />}
      {/* An icon button has room for the spinner only; its name comes from aria-label. */}
      {(loading || outcome !== null) && size === 'icon' ? null : <Slot.Slottable>{children}</Slot.Slottable>}
    </Element>
  );
});

function OutcomeMark({ outcome }: { outcome: Outcome }) {
  const Icon = outcome === 'success' ? Check : X;
  return (
    <>
      <Icon aria-hidden data-outcome={outcome} className="animate-mark-in" />
      <span role="status" className="sr-only">
        {outcome === 'success' ? 'Done' : 'Failed'}
      </span>
    </>
  );
}

export interface IconButtonProps extends Omit<ButtonProps, 'aria-label' | 'asChild' | 'size'> {
  /** The accessible name. Required, because an icon alone has none. */
  label: string;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, variant = 'ghost', ...props },
  ref,
) {
  return <Button ref={ref} variant={variant} size="icon" aria-label={label} {...props} />;
});
