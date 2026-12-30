import { Button, cn } from '@yoke/ui';
import { memo, useMemo, useState } from 'react';
import { Coloured, useHighlighted } from './highlight.tsx';
import type { Token } from './highlighter.ts';

/** Lines are drawn in blocks that the browser leaves out while they are not on the screen. */
const BLOCK = 100;
/** At first, and with every wish for more. */
const STEP = 5_000;

interface CodeViewProps {
  path: string;
  text: string;
  wrap: boolean;
}

/** The text of a file with numbers and colours. Nothing in it can be changed. */
export function CodeView({ path, text, wrap }: CodeViewProps) {
  const lines = useMemo(() => text.replace(/\n$/, '').split('\n'), [text]);
  const coloured = useHighlighted(text, path);
  const [limit, setLimit] = useState(STEP);
  const shown = Math.min(lines.length, limit);
  const blocks = Math.ceil(shown / BLOCK);
  return (
    <div
      role="group"
      aria-label={`Text of ${path}`}
      tabIndex={0}
      className="min-h-0 flex-1 overflow-auto overscroll-contain focus-visible:-outline-offset-2"
    >
      <div className={cn('py-2 font-mono text-xs leading-relaxed', !wrap && 'w-max min-w-full')}>
        {Array.from({ length: blocks }, (_, block) => (
          <Block
            key={block}
            first={block * BLOCK}
            lines={lines.slice(block * BLOCK, Math.min((block + 1) * BLOCK, shown))}
            coloured={coloured}
            wrap={wrap}
            digits={String(lines.length).length}
          />
        ))}
      </div>
      {shown < lines.length && (
        <div className="sticky left-0 border-t border-border p-3 text-center">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setLimit(limit + STEP);
            }}
          >
            Show more of {lines.length.toLocaleString('en')} lines
          </Button>
        </div>
      )}
    </div>
  );
}

const Block = memo(
  function Block({
    first,
    lines,
    coloured,
    wrap,
    digits,
  }: {
    first: number;
    lines: readonly string[];
    coloured: Token[][] | null;
    wrap: boolean;
    digits: number;
  }) {
    return (
      <div
        className="[content-visibility:auto]"
        style={{ containIntrinsicSize: `auto ${String(lines.length * 1.25)}rem` }}
      >
        {lines.map((line, index) => {
          const tokens = coloured?.[first + index];
          return (
            <div key={index} className="flex">
              {/* As a picture of the number, so that it is not copied with the text. */}
              <span
                aria-hidden
                data-number={first + index + 1}
                className="sticky left-0 shrink-0 bg-background pr-4 pl-3 text-right text-muted-foreground tabular-nums select-none before:content-[attr(data-number)]"
                style={{ minWidth: `calc(${String(digits)}ch + 1.75rem)` }}
              />
              <span
                className={cn(
                  'min-w-0 flex-1 pr-4',
                  wrap ? 'wrap-anywhere whitespace-pre-wrap' : 'whitespace-pre',
                )}
              >
                {tokens ? <Coloured tokens={tokens} /> : line}
                {'\n'}
              </span>
            </div>
          );
        })}
      </div>
    );
  },
  // The lines are cut anew each time, and the same as long as the text is.
  (a, b) =>
    a.coloured === b.coloured &&
    a.wrap === b.wrap &&
    a.first === b.first &&
    a.digits === b.digits &&
    a.lines.length === b.lines.length &&
    a.lines.every((line, index) => line === b.lines[index]),
);
