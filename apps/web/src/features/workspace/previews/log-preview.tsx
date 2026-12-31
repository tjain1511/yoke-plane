import { Button, cn } from '@yoke/ui';
import { memo, useMemo, useState } from 'react';
import { type Piece, readColours } from './ansi.ts';
import { Scrolled } from './scroll-area.tsx';

/** The 8 colours of a terminal, from what the product has. Bright ones are the same: both are to be read. */
const COLOURS = [
  'text-muted-foreground',
  'text-destructive',
  'text-success',
  'text-warning',
  'text-info',
  'text-terminal-magenta',
  'text-terminal-cyan',
  'text-foreground',
];
const BACKGROUNDS = [
  'bg-muted',
  'bg-destructive/20',
  'bg-success/20',
  'bg-warning/20',
  'bg-info/20',
  'bg-terminal-magenta/20',
  'bg-terminal-cyan/20',
  'bg-muted',
];

function Written({ piece }: { piece: Piece }) {
  const { text, color, background, bold, dim, italic, underline } = piece;
  return (
    <span
      className={cn(
        typeof color === 'number' && COLOURS[color % 8],
        typeof background === 'number' && BACKGROUNDS[background % 8],
        bold && 'font-semibold',
        dim && 'text-muted-foreground',
        italic && 'italic',
        underline && 'underline',
      )}
      style={{
        ...(typeof color === 'string' && { color }),
        ...(typeof background === 'string' && { backgroundColor: background }),
      }}
    >
      {text}
    </span>
  );
}

/** Text with the colours that a program wrote for a terminal. */
export const TerminalText = memo(function TerminalText({ lines }: { lines: readonly Piece[][] }) {
  return lines.map((line, index) => (
    <span key={index} className="block min-h-[1lh]">
      {line.map((piece, at) => (
        <Written key={at} piece={piece} />
      ))}
    </span>
  ));
});

const STEP = 2_000;

/** A log. Its end is what people look for, so that is what is shown of a long one. */
export function LogPreview({ path, text, wrap }: { path: string; text: string; wrap: boolean }) {
  const lines = useMemo(() => readColours(text.replace(/\n$/, '')), [text]);
  const [limit, setLimit] = useState(STEP);
  const hidden = Math.max(0, lines.length - limit);
  return (
    <Scrolled path={path}>
      {hidden > 0 && (
        <div className="sticky left-0 border-b border-border p-3 text-center">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setLimit(limit + STEP);
            }}
          >
            Show earlier lines ({hidden.toLocaleString('en')} more)
          </Button>
        </div>
      )}
      <pre
        className={cn(
          'p-3 font-mono text-xs leading-relaxed',
          wrap ? 'wrap-anywhere whitespace-pre-wrap' : 'w-max min-w-full',
        )}
      >
        <TerminalText lines={lines.slice(hidden)} />
      </pre>
    </Scrolled>
  );
}
