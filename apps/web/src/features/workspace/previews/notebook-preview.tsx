import { Button, cn } from '@yoke/ui';
import { type ReactNode, useMemo, useState } from 'react';
import { Markdown } from '../../chat/markdown.tsx';
import { Coloured, useHighlighted } from '../highlight.tsx';
import { TextFolderContext } from '../open-workspace.ts';
import { Quiet } from '../parts.tsx';
import { directoryOf } from '../paths.ts';
import { readColours } from './ansi.ts';
import { TerminalText } from './log-preview.tsx';
import { type NotebookCell, readNotebook, type Shown } from './notebook.ts';
import { Scrolled } from './scroll-area.tsx';

const CELLS = 100;
/** For the colours of the code, which go by the name of a file. */
const ENDINGS: Record<string, string> = { python: 'py', javascript: 'js', typescript: 'ts', julia: 'jl' };

/** A notebook with what its cells said when they ran. Nothing runs here. */
export function NotebookPreview({ path, text, source }: { path: string; text: string; source: ReactNode }) {
  const notebook = useMemo(() => readNotebook(text), [text]);
  const [limit, setLimit] = useState(CELLS);
  if (!notebook) {
    return (
      <>
        <Quiet>This cannot be read as a notebook. Here is its text.</Quiet>
        {source}
      </>
    );
  }
  const { cells, language } = notebook;
  if (cells.length === 0) return <Quiet>This notebook is empty.</Quiet>;
  const name = `cell.${ENDINGS[language.toLowerCase()] ?? language.toLowerCase()}`;
  return (
    <Scrolled path={path}>
      <TextFolderContext value={directoryOf(path)}>
        <ol className="mx-auto grid max-w-4xl gap-4 p-4 *:min-w-0" aria-label="Cells">
          {cells.slice(0, limit).map((cell, index) => (
            <li key={index}>
              <Cell cell={cell} name={name} />
            </li>
          ))}
        </ol>
      </TextFolderContext>
      {cells.length > limit && (
        <div className="border-t border-border p-3 text-center">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setLimit(limit + CELLS);
            }}
          >
            Show more of {cells.length.toLocaleString('en')} cells
          </Button>
        </div>
      )}
    </Scrolled>
  );
}

function Cell({ cell: { kind, source, count, outputs }, name }: { cell: NotebookCell; name: string }) {
  if (kind === 'markdown') {
    return (
      <div className="grid gap-3 px-1 text-sm leading-relaxed wrap-anywhere">
        <Markdown text={source} />
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-md border border-border">
      <div className="bg-muted/50">
        {count !== null && (
          <p className="px-3 pt-2 font-mono text-xs text-muted-foreground">
            <span className="sr-only">Run number </span>[{count}]
          </p>
        )}
        <Code text={source} name={kind === 'code' ? name : 'raw'} />
      </div>
      {outputs.map((output, index) => (
        <div key={index} className="border-t border-border">
          <Output output={output} />
        </div>
      ))}
    </div>
  );
}

const block = 'overflow-x-auto p-3 font-mono text-xs leading-relaxed focus-visible:-outline-offset-2';

function Code({ text, name }: { text: string; name: string }) {
  const coloured = useHighlighted(text, name);
  return (
    <pre role="group" aria-label="Code" tabIndex={0} className={block}>
      {coloured
        ? coloured.map((tokens, index) => (
            <span key={index} className="block min-h-[1lh]">
              <Coloured tokens={tokens} />
            </span>
          ))
        : text}
    </pre>
  );
}

function Output({ output }: { output: Shown }) {
  if (output.kind === 'picture') {
    // Plots are drawn for white paper.
    return <img src={output.url} alt="Output of the cell" className="max-w-full bg-white p-3" />;
  }
  if (output.kind === 'markdown') {
    return (
      <div className="grid gap-3 p-3 text-sm wrap-anywhere">
        <Markdown text={output.text} />
      </div>
    );
  }
  if (output.kind === 'nothing') {
    return <p className="p-3 text-xs text-muted-foreground">An output of type {output.type} is not shown.</p>;
  }
  return (
    <pre
      role="group"
      aria-label={output.kind === 'error' ? 'Error' : 'Output'}
      tabIndex={0}
      className={cn(block, 'max-h-96 overflow-y-auto', output.kind === 'error' && 'bg-destructive/10')}
    >
      <TerminalText lines={readColours(output.text.replace(/\n$/, ''))} />
    </pre>
  );
}
