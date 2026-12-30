import { Button, cn } from '@yoke/ui';
import { useMemo, useState } from 'react';
import { type DiffLine, type Hunk, parseDiff, sideBySide } from './diff.ts';
import { Coloured, useHighlighted } from './highlight.tsx';
import type { Token } from './highlighter.ts';

export type DiffLayout = 'unified' | 'split';

/** More than this is folded until somebody asks: it is mostly generated. */
const FOLD_FROM = 800;
const TONES = { same: '', added: 'bg-success/10', removed: 'bg-destructive/10' } as const;
const SIGNS = { same: ' ', added: '+', removed: '−' } as const;
const numberClassName = 'w-px pr-3 pl-2 text-right align-top text-muted-foreground tabular-nums select-none';

interface DiffViewProps {
  path: string;
  /** What git printed for the file. */
  text: string;
  truncated?: boolean;
  layout?: DiffLayout;
  wrap?: boolean;
}

/** What changed in one file, in colours, with the numbers of the lines. */
export function DiffView({ path, text, truncated = false, layout = 'unified', wrap = false }: DiffViewProps) {
  const hunks = useMemo(() => parseDiff(text), [text]);
  const count = hunks.reduce((sum, { lines }) => sum + lines.length, 0);
  const [all, setAll] = useState(false);
  const folded = count > FOLD_FROM && !all;
  const coloured = useColours(hunks, path);
  if (hunks.length === 0) {
    return <p className="p-4 text-sm text-muted-foreground">No line of it changed.</p>;
  }
  let room = folded ? FOLD_FROM : Infinity;
  const shown = hunks.flatMap((hunk) => {
    if (room <= 0) return [];
    const lines = hunk.lines.slice(0, room);
    room -= hunk.lines.length;
    return { ...hunk, lines };
  });
  const Rows = layout === 'split' ? SplitRows : UnifiedRows;
  return (
    <>
      <div
        role="group"
        aria-label={`Changes of ${path}`}
        tabIndex={0}
        className="overflow-x-auto focus-visible:-outline-offset-2"
      >
        <table
          className={cn(
            'w-full border-collapse py-2 font-mono text-xs leading-relaxed',
            wrap ? 'wrap-anywhere whitespace-pre-wrap' : 'whitespace-pre',
            // Two halves of the same width, whatever is in them.
            layout === 'split' && wrap && 'table-fixed',
          )}
        >
          {layout === 'split' && wrap && (
            <colgroup>
              <col className="w-12" />
              <col />
              <col className="w-12" />
              <col />
            </colgroup>
          )}
          {shown.map((hunk, index) => (
            <tbody key={index}>
              <tr className="bg-muted text-muted-foreground">
                <td colSpan={4} className="px-3 py-1 font-sans whitespace-normal">
                  {hunk.skipped > 0
                    ? `${String(hunk.skipped)} ${hunk.skipped === 1 ? 'line' : 'lines'} not shown`
                    : 'Start of the file'}
                  {hunk.title !== '' && <span className="font-mono"> · {hunk.title}</span>}
                </td>
              </tr>
              <Rows lines={hunk.lines} coloured={coloured} />
            </tbody>
          ))}
        </table>
      </div>
      {folded && (
        <div className="border-t border-border p-3 text-center">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setAll(true);
            }}
          >
            Show all {count.toLocaleString('en')} lines
          </Button>
        </div>
      )}
      {truncated && (
        <p className="border-t border-border p-4 text-xs text-muted-foreground">
          This is only the beginning. The rest is too long to show here.
        </p>
      )}
    </>
  );
}

type Colours = ReadonlyMap<DiffLine, Token[]>;

/** Both sides are coloured as one text each. What is not shown between them can mislead it, which is rare. */
function useColours(hunks: readonly Hunk[], path: string): Colours {
  const lines = useMemo(() => hunks.flatMap(({ lines }) => lines), [hunks]);
  const before = useMemo(() => lines.filter(({ kind }) => kind !== 'added'), [lines]);
  const after = useMemo(() => lines.filter(({ kind }) => kind !== 'removed'), [lines]);
  const textOf = (side: readonly DiffLine[]) => side.map(({ text }) => text).join('\n');
  const old = useHighlighted(
    useMemo(() => textOf(before), [before]),
    path,
  );
  const now = useHighlighted(
    useMemo(() => textOf(after), [after]),
    path,
  );
  return useMemo(() => {
    const colours = new Map<DiffLine, Token[]>();
    for (const [index, line] of before.entries()) if (old?.[index]) colours.set(line, old[index]);
    for (const [index, line] of after.entries()) if (now?.[index]) colours.set(line, now[index]);
    return colours;
  }, [before, after, old, now]);
}

function Text({ line, coloured }: { line: DiffLine; coloured: Colours }) {
  const tokens = coloured.get(line);
  return (
    <>
      <span aria-hidden className="mr-2 text-muted-foreground select-none">
        {SIGNS[line.kind]}
      </span>
      {line.kind !== 'same' && <span className="sr-only">{line.kind}: </span>}
      {tokens ? <Coloured tokens={tokens} /> : line.text}
    </>
  );
}

function UnifiedRows({ lines, coloured }: { lines: readonly DiffLine[]; coloured: Colours }) {
  return lines.map((line, index) => (
    <tr key={index} className={TONES[line.kind]}>
      <td className={numberClassName}>{line.before}</td>
      <td className={numberClassName}>{line.after}</td>
      <td colSpan={2} className="pr-4">
        <Text line={line} coloured={coloured} />
      </td>
    </tr>
  ));
}

function SplitRows({ lines, coloured }: { lines: readonly DiffLine[]; coloured: Colours }) {
  return sideBySide(lines).map((pair, index) => (
    <tr key={index}>
      {(['before', 'after'] as const).map((side) => {
        const line = pair[side];
        const tone = line ? TONES[line.kind] : 'bg-muted/50';
        return [
          <td key={`${side}-number`} className={cn(numberClassName, tone)}>
            {line?.[side]}
          </td>,
          <td
            key={side}
            className={cn('pr-4 align-top', side === 'before' && 'border-r border-border', tone)}
          >
            {line && <Text line={line} coloured={coloured} />}
          </td>,
        ];
      })}
    </tr>
  ));
}
