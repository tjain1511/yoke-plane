import { type CSSProperties, type ReactNode, useLayoutEffect, useRef } from 'react';
import { cn } from '../lib/cn.ts';
import type { ResolvedTheme } from '../theme/theme.tsx';
import {
  BRAND_PALETTE,
  LOGO,
  SYMBOL,
  SYMBOL_COMPACT,
  SYMBOL_COMPACT_RUNNING,
  SYMBOL_ONE_COLOUR,
  SYMBOL_RUNNING,
} from './artwork.tsx';

export const PRODUCT_NAME = 'Yoke Plane';

const MARK_SIZES = { xs: 'size-4', sm: 'size-5', md: 'size-6', lg: 'size-8', xl: 'size-12' };
export type BrandMarkSize = keyof typeof MARK_SIZES;
/** Up to 20 pixels the signs on the tiles would blur, so the drawing of the favicon is used. */
const isCompact = (size: BrandMarkSize) => size === 'xs' || size === 'sm';

const LOGO_SIZES = { sm: 'h-5', md: 'h-7', lg: 'h-10' };

interface ArtworkProps {
  artwork: { viewBox: string; shapes: ReactNode };
  /** The accessible name, or `null` when text beside it says the same. */
  label: string | null;
  /** The colours for one theme, whatever the page shows. Without it they follow the page. */
  theme?: ResolvedTheme | undefined;
  className: string;
}

function themeColours(theme: ResolvedTheme): CSSProperties {
  const { ink, orange, blue, glyph, pulseOrange, pulseBlue } = BRAND_PALETTE[theme];
  return {
    '--brand-ink': ink,
    '--brand-orange': orange,
    '--brand-blue': blue,
    '--brand-glyph': glyph,
    '--brand-pulse-orange': pulseOrange,
    '--brand-pulse-blue': pulseBlue,
    // React's type does not know custom properties.
  } as CSSProperties;
}

function Artwork({ artwork, label, theme, className }: ArtworkProps) {
  return (
    <svg
      viewBox={artwork.viewBox}
      className={className}
      {...(theme && { style: themeColours(theme) })}
      {...(label === null ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    >
      {artwork.shapes}
    </svg>
  );
}

export interface BrandMarkProps {
  size?: BrandMarkSize;
  /** `mono` is one shape in the colour of the text around it. */
  variant?: 'colour' | 'mono';
  /** Decorative without one. */
  label?: string | null;
  theme?: ResolvedTheme;
  className?: string;
}

/** The symbol. */
export function BrandMark({
  size = 'md',
  variant = 'colour',
  label = null,
  theme,
  className,
}: BrandMarkProps) {
  const drawing = isCompact(size) ? SYMBOL_COMPACT : SYMBOL;
  return (
    <Artwork
      artwork={variant === 'mono' ? SYMBOL_ONE_COLOUR : drawing}
      label={label}
      theme={theme}
      className={cn('shrink-0', MARK_SIZES[size], className)}
    />
  );
}

export interface BrandLogoProps {
  size?: keyof typeof LOGO_SIZES;
  /** `null` inside something that has the name already, such as a link. */
  label?: string | null;
  theme?: ResolvedTheme;
  className?: string;
}

/** Symbol and wordmark. Keep an eighth of its height free on every side. */
export function BrandLogo({ size = 'md', label = PRODUCT_NAME, theme, className }: BrandLogoProps) {
  return (
    <Artwork
      artwork={LOGO}
      label={label}
      theme={theme}
      className={cn('w-auto shrink-0', LOGO_SIZES[size], className)}
    />
  );
}

export interface BrandWorkingProps {
  /** `starting`: a machine is on its way, and the tiles are lit in turn. `running`: an agent works. */
  phase?: 'starting' | 'running';
  size?: BrandMarkSize;
  theme?: ResolvedTheme;
  className?: string;
}

/**
 * The symbol at work. Always decorative: put text beside it that says what is happening.
 * It stands still for people who asked for less motion, see styles/brand.css.
 */
export function BrandWorking({ phase = 'running', size = 'md', theme, className }: BrandWorkingProps) {
  const frame = useRef<HTMLSpanElement>(null);
  // Every symbol on the page shows the same moment of the loop. So nothing jumps when one takes the
  // place of another, first of all of the one in index.html.
  useLayoutEffect(() => {
    // jsdom has no animations.
    if (!('getAnimations' in Element.prototype)) return;
    for (const animation of frame.current?.getAnimations({ subtree: true }) ?? []) animation.startTime = 0;
  }, [phase]);
  return (
    <span ref={frame} className={cn('inline-flex shrink-0', MARK_SIZES[size], className)}>
      <Artwork
        artwork={isCompact(size) ? SYMBOL_COMPACT_RUNNING : SYMBOL_RUNNING}
        label={null}
        theme={theme}
        className={cn('size-full', phase === 'starting' ? 'brand-starting' : 'brand-running')}
      />
    </span>
  );
}

export interface BrandSpinnerProps {
  /** Announced to screen readers. Pass `null` when nearby text already says it. */
  label?: string | null;
  size?: BrandMarkSize;
  className?: string;
}

/** For a whole page or panel that is loading. Inside buttons and lines of text use Spinner. */
export function BrandSpinner({ label = 'Loading', size = 'xl', className }: BrandSpinnerProps) {
  const symbol = <BrandWorking size={size} {...(className && { className })} />;
  if (label === null) return symbol;
  return (
    <span role="status" className="inline-flex">
      {symbol}
      <span className="sr-only">{label}</span>
    </span>
  );
}
