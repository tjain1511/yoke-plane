import type { ChangedFile, FileDiff, RepositoryChanges } from '@yoke/contracts';
import { Button, cn, Sheet, SheetContent, SheetDescription, SheetTitle, Spinner } from '@yoke/ui';
import { useEffect, useState } from 'react';
import { useRepositoryAction } from '../../api/git-queries.ts';
import { OutcomeAlert } from './change-dialogs.tsx';
import { counted } from './repositories.ts';

/** As many as fit beside a chat. */
const FEW = 8;
const LETTERS = { added: 'A', modified: 'M', deleted: 'D' } as const;
const LETTER_TONES = { added: 'text-success', modified: 'text-info', deleted: 'text-destructive' } as const;
const STATES: Record<ChangedFile['state'], string> = {
  uncommitted: 'not committed',
  committed: 'not pushed',
  pushed: 'pushed',
};

interface ChangedFilesProps {
  org: string;
  sessionId: string;
  changes: RepositoryChanges;
  /** Whether the machine can be asked what changed in a file. */
  canLook: boolean;
}

export function ChangedFiles({ org, sessionId, changes, canLook }: ChangedFilesProps) {
  const { files, counts } = changes;
  const [showAll, setShowAll] = useState(false);
  const [path, setPath] = useState<string | null>(null);
  const shown = showAll ? files : files.slice(0, FEW);
  return (
    <div className="grid grid-cols-1 gap-1">
      <ul aria-label="Changed files" className="-mx-2 grid grid-cols-1">
        {shown.map((file) => (
          <li key={file.path}>
            {canLook ? (
              <button
                type="button"
                className="flex w-full rounded-md px-2 py-1 text-left hover:bg-accent pointer-coarse:min-h-10 pointer-coarse:items-center"
                onClick={() => {
                  setPath(file.path);
                }}
              >
                <File file={file} />
              </button>
            ) : (
              <div className="flex px-2 py-1">
                <File file={file} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {files.length > FEW && (
        <Button
          size="sm"
          variant="ghost"
          className="-ml-2 justify-self-start px-2 text-muted-foreground"
          onClick={() => {
            setShowAll(!showAll);
          }}
        >
          {showAll ? 'Show fewer' : `Show all ${String(files.length)}`}
        </Button>
      )}
      {showAll && counts.files > files.length && (
        <p className="text-xs text-muted-foreground">
          And {counted(counts.files - files.length, 'more file')}, too many to list.
        </p>
      )}
      {path !== null && (
        <DiffSheet
          org={org}
          sessionId={sessionId}
          path={path}
          onClose={() => {
            setPath(null);
          }}
        />
      )}
    </div>
  );
}

function File({ file: { path, change, additions, deletions, binary, state } }: { file: ChangedFile }) {
  const at = path.lastIndexOf('/') + 1;
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-2 text-xs">
      <span className={cn('w-3 shrink-0 font-mono', LETTER_TONES[change])}>
        <span aria-hidden>{LETTERS[change]}</span>
        <span className="sr-only">{change} </span>
      </span>
      {/* The end of a path tells more than its start. */}
      <span className="flex min-w-0 flex-1" title={path}>
        {/* An empty one would move the line of text up. */}
        {at > 0 && <span className="min-w-0 truncate text-muted-foreground">{path.slice(0, at)}</span>}
        <span className={cn('max-w-full shrink-0 truncate', change === 'deleted' && 'line-through')}>
          {path.slice(at)}
        </span>
      </span>
      {state !== 'pushed' && <span className="sr-only">, {STATES[state]}, </span>}
      <span className="shrink-0 text-muted-foreground tabular-nums">
        {binary ? (
          'binary'
        ) : (
          <>
            <span className="sr-only">{`${String(additions)} lines added, ${String(deletions)} removed`}</span>
            <span aria-hidden>{`+${String(additions)} −${String(deletions)}`}</span>
          </>
        )}
      </span>
    </span>
  );
}

/** The changes of one file, as the machine has it now. */
function DiffSheet({
  org,
  sessionId,
  path,
  onClose,
}: {
  org: string;
  sessionId: string;
  path: string;
  onClose: () => void;
}) {
  const { mutate, data, error } = useRepositoryAction(org, sessionId);
  // One request for the open sheet: its content is of this moment.
  useEffect(() => {
    mutate({ action: { kind: 'diff', path }, idempotencyKey: crypto.randomUUID() });
  }, [mutate, path]);
  const diff = data?.ok ? data.diff : null;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="w-full max-w-none sm:max-w-3xl">
        <div className="grid shrink-0 gap-1 border-b border-border px-4 py-3.5 pr-12">
          <SheetTitle className="text-base wrap-anywhere">{path}</SheetTitle>
          <SheetDescription className="text-xs">
            Everything that changed since the session began, committed or not.
          </SheetDescription>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {diff ? (
            <Diff diff={diff} />
          ) : data || error ? (
            <div className="p-4">
              <OutcomeAlert title="The changes could not be shown" outcome={data} error={error} />
            </div>
          ) : (
            <p role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
              <Spinner label={null} />
              Asking the machine
            </p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

const LINE_TONES: Record<string, string> = {
  '+': 'bg-success/10',
  '-': 'bg-destructive/10',
  '@': 'bg-muted text-muted-foreground',
};

function Diff({ diff: { path, text, binary, truncated } }: { diff: FileDiff }) {
  if (binary) return <p className="p-4 text-sm text-muted-foreground">This is a binary file.</p>;
  const lines = text.replace(/\n$/, '').split('\n');
  // What git prints before the first change repeats the name of the file.
  const start = lines.findIndex((line) => line.startsWith('@@'));
  return (
    <>
      <pre
        role="group"
        aria-label={`Changes of ${path}`}
        tabIndex={0}
        className="min-w-max py-2 font-mono text-xs leading-relaxed focus-visible:-outline-offset-2"
      >
        {lines.slice(Math.max(start, 0)).map((line, index) => (
          <span key={index} className={cn('block px-4 whitespace-pre', LINE_TONES[line.charAt(0)])}>
            {line === '' ? ' ' : line}
          </span>
        ))}
      </pre>
      {truncated && (
        <p className="border-t border-border p-4 text-xs text-muted-foreground">
          This is only the beginning. The rest is too long to show here.
        </p>
      )}
    </>
  );
}
