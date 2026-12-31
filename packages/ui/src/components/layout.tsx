import { cva, type VariantProps } from 'class-variance-authority';
import { Avatar as RadixAvatar, ScrollArea as RadixScrollArea, Separator as RadixSeparator } from 'radix-ui';
import { type ComponentPropsWithoutRef, forwardRef, type ReactNode } from 'react';
import { cn } from '../lib/cn.ts';
import { TYPE } from '../lib/type.ts';
import { withClass } from '../lib/with-class.tsx';

/** Decorative unless `decorative={false}`. */
export function Separator({
  className,
  decorative = true,
  ...props
}: ComponentPropsWithoutRef<typeof RadixSeparator.Root>) {
  return (
    <RadixSeparator.Root
      decorative={decorative}
      className={cn(
        'shrink-0 bg-border data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full',
        'data-[orientation=vertical]:w-px data-[orientation=vertical]:self-stretch',
        className,
      )}
      {...props}
    />
  );
}

export const Card = withClass(
  'div',
  'flex flex-col gap-5 rounded-xl border border-border bg-card py-5 text-card-foreground shadow-xs',
  'Card',
);
export const CardHeader = withClass('div', 'grid gap-1.5 px-5', 'CardHeader');
export const CardDescription = withClass('p', 'text-sm text-muted-foreground', 'CardDescription');
export const CardContent = withClass('div', 'px-5', 'CardContent');
export const CardFooter = withClass('div', 'flex items-center gap-2 px-5', 'CardFooter');

export type HeadingLevel = 'h1' | 'h2' | 'h3' | 'h4';

export interface CardTitleProps extends ComponentPropsWithoutRef<'h3'> {
  /** Pick the level that fits the page outline; the look stays the same. */
  as?: HeadingLevel;
}

export const CardTitle = forwardRef<HTMLHeadingElement, CardTitleProps>(function CardTitle(
  { as: Heading = 'h3', className, ...props },
  ref,
) {
  return <Heading ref={ref} className={cn(TYPE.section, className)} {...props} />;
});

export const badgeVariants = cva(
  'inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap [&_svg:not(.glyph-layer)]:size-3',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        outline: 'border-border text-foreground',
        info: 'border-info/25 bg-info/10 text-info',
        success: 'border-success/25 bg-success/10 text-success',
        warning: 'border-warning/25 bg-warning/10 text-warning',
        destructive: 'border-destructive/25 bg-destructive/10 text-destructive',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export interface BadgeProps extends ComponentPropsWithoutRef<'span'>, VariantProps<typeof badgeVariants> {}

export const Badge = forwardRef<HTMLSpanElement, BadgeProps>(function Badge(
  { variant, className, ...props },
  ref,
) {
  return <span ref={ref} className={cn(badgeVariants({ variant }), className)} {...props} />;
});

const avatarVariants = cva(
  'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted font-medium text-foreground select-none',
  {
    variants: {
      size: {
        xs: 'size-4 text-[0.5rem]',
        sm: 'size-6 text-[0.625rem]',
        md: 'size-8 text-xs',
        lg: 'size-10 text-sm',
      },
    },
    defaultVariants: { size: 'md' },
  },
);

const graphemes = new Intl.Segmenter();

function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const ends = words.length > 1 ? [words.at(0), words.at(-1)] : words;
  const letters = ends.map((word = '') => graphemes.segment(word).containing(0)?.segment ?? '');
  return letters.join('').toUpperCase() || '?';
}

export interface AvatarProps extends VariantProps<typeof avatarVariants> {
  name: string;
  src?: string | undefined;
  /** Hides it from screen readers, for when the name is written next to it. */
  decorative?: boolean;
  className?: string;
}

export function Avatar({ name, src, size, decorative = false, className }: AvatarProps) {
  return (
    <RadixAvatar.Root
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': name })}
      className={cn(avatarVariants({ size }), className)}
    >
      {src && <RadixAvatar.Image src={src} alt="" className="size-full object-cover" />}
      <RadixAvatar.Fallback aria-hidden>{initials(name)}</RadixAvatar.Fallback>
    </RadixAvatar.Root>
  );
}

export const Kbd = withClass(
  'kbd',
  'inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-border bg-muted px-1 font-mono text-xs text-muted-foreground',
  'Kbd',
);

/** A placeholder shape. Mark the loading region itself with `aria-busy`. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('h-4 animate-skeleton rounded-md bg-accent', className)} />;
}

export interface ScrollAreaProps {
  /** Names the region: it takes focus so the keyboard can scroll it. */
  label: string;
  children: ReactNode;
  orientation?: 'vertical' | 'horizontal' | 'both';
  /** Set the size limit here, for example `h-64`. */
  className?: string;
}

export function ScrollArea({ label, children, orientation = 'vertical', className }: ScrollAreaProps) {
  const bars = orientation === 'both' ? (['vertical', 'horizontal'] as const) : [orientation];
  return (
    <RadixScrollArea.Root className={cn('relative overflow-hidden', className)}>
      <RadixScrollArea.Viewport
        role="region"
        aria-label={label}
        tabIndex={0}
        className="size-full rounded-[inherit] focus-visible:-outline-offset-2"
      >
        {children}
      </RadixScrollArea.Viewport>
      {bars.map((bar) => (
        <RadixScrollArea.Scrollbar
          key={bar}
          orientation={bar}
          className={cn(
            'flex touch-none p-0.5 select-none',
            bar === 'vertical' ? 'h-full w-2.5' : 'h-2.5 flex-col',
          )}
        >
          <RadixScrollArea.Thumb className="relative flex-1 rounded-full bg-input" />
        </RadixScrollArea.Scrollbar>
      ))}
      <RadixScrollArea.Corner />
    </RadixScrollArea.Root>
  );
}
