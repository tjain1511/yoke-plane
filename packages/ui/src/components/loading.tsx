import type { ReactNode } from 'react';
import { cn } from '../lib/cn.ts';
import { Skeleton } from './layout.tsx';
import { BusyMark } from './spinner.tsx';
import { StatusGlyph, type StatusGlyphState } from './status-glyph.tsx';
import { StatusText } from './status-text.tsx';

export interface LoadingLineProps {
  /** What goes on, as in "Loading the branches". */
  children: string;
  /** The picture of a step that has one, as `cloning`. The small mark without it. */
  glyph?: StatusGlyphState;
  /** What comes after the words and does not shimmer, such as how far it is. */
  detail?: ReactNode;
  className?: string;
}

/** A wait that has a name: a small picture and the words, which are read out. */
export function LoadingLine({ children, glyph, detail, className }: LoadingLineProps) {
  return (
    <p
      role="status"
      className={cn('flex min-w-0 items-center gap-2 text-sm text-muted-foreground', className)}
    >
      {glyph === undefined ? <BusyMark /> : <StatusGlyph state={glyph} />}
      <StatusText>{children}</StatusText>
      {detail}
    </p>
  );
}

export interface LoadingRowsProps {
  /** For screen readers, as in "Loading the files". */
  label: string;
  rows?: number;
  /** With a place for an icon in front of each. */
  icon?: boolean;
  className?: string;
}

const WIDTHS = ['w-2/3', 'w-1/2', 'w-3/4', 'w-2/5'];

/** The shapes of a list that is on its way. */
export function LoadingRows({ label, rows = 3, icon = false, className }: LoadingRowsProps) {
  return (
    <div role="status" className={cn('grid gap-3 py-1', className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex items-center gap-2">
          {icon && <Skeleton className="size-4 shrink-0" />}
          <Skeleton className={cn(WIDTHS[row % WIDTHS.length])} />
        </div>
      ))}
    </div>
  );
}
