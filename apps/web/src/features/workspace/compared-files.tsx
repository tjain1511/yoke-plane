import type { ComparedFile, ComparedRange } from '@yoke/contracts';
import { Button, cn, IconButton } from '@yoke/ui';
import { ChevronRight, FileText } from 'lucide-react';
import { useState } from 'react';
import { useWorkspace } from '../../api/workspace-queries.ts';
import { counted } from '../git/repositories.ts';
import { Lines } from '../git/changes-section.tsx';
import { DiffView } from './diff-view.tsx';
import { ChangeLetter, changeName, Failed, LoadingRows, Quiet } from './parts.tsx';
import { directoryOf, joined, nameOf } from './paths.ts';
import { useWorkspaceContext } from './workspace-context.ts';

/** So few and small that they are all open at first. */
const OPEN = { files: 6, lines: 400 };
/** Each open one asks the machine. */
const MOST_AT_ONCE = 30;

interface ComparedFilesProps {
  repository: string;
  range: ComparedRange;
  files: readonly ComparedFile[];
  /** All of them, also those that are too many to list. */
  total: number;
  /** The one that somebody came for. */
  path: string | undefined;
}

/** The files that differ between two states of a repository, each with its changes below its name. */
export function ComparedFiles({ repository, range, files, total, path }: ComparedFilesProps) {
  const lines = files.reduce((sum, { additions, deletions }) => sum + additions + deletions, 0);
  const areFew = files.length <= OPEN.files && lines <= OPEN.lines;
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const isOpen = (file: ComparedFile) =>
    chosen.get(file.path) ?? (path === undefined ? areFew : file.path === path);
  const allOpen = files.every(isOpen);
  const sum = (key: 'additions' | 'deletions') => files.reduce((all, file) => all + file[key], 0);
  return (
    <div className="grid grid-cols-1">
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 px-3 py-1 text-sm">
        <span>{counted(total, 'file')}</span>
        <Lines additions={sum('additions')} deletions={sum('deletions')} />
        {files.length > 1 && files.length <= MOST_AT_ONCE && (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto px-2 text-muted-foreground"
            onClick={() => {
              setChosen(new Map(files.map((file) => [file.path, !allOpen])));
            }}
          >
            {allOpen ? 'Close all' : 'Open all'}
          </Button>
        )}
      </div>
      <ul aria-label="Files that differ" className="grid grid-cols-1 border-t border-border">
        {files.map((file) => (
          <File
            key={file.path}
            {...{ repository, range, file }}
            open={isOpen(file)}
            onOpenChange={(open) => {
              setChosen(new Map(chosen).set(file.path, open));
            }}
          />
        ))}
      </ul>
      {total > files.length && (
        <Quiet>And {counted(total - files.length, 'more file')}, too many to list.</Quiet>
      )}
    </div>
  );
}

function File({
  repository,
  range,
  file,
  open,
  onOpenChange,
}: {
  repository: string;
  range: ComparedRange;
  file: ComparedFile;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { go } = useWorkspaceContext();
  const { path, previousPath, change, additions, deletions, binary } = file;
  const directory = directoryOf(path);
  return (
    <li className="min-w-0 border-b border-border">
      <div className="sticky top-0 z-(--z-sticky) flex items-center gap-1 bg-background pr-2">
        <button
          type="button"
          aria-expanded={open}
          aria-label={[
            path,
            changeName(change),
            binary ? 'binary' : `${String(additions)} added, ${String(deletions)} removed`,
          ].join(', ')}
          title={path}
          className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-3 py-1 text-left text-xs hover:bg-accent focus-visible:-outline-offset-2 pointer-coarse:min-h-10"
          onClick={() => {
            onOpenChange(!open);
          }}
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform',
              open && 'rotate-90',
            )}
          />
          <ChangeLetter change={change} />
          <span className="flex min-w-0 flex-1">
            {directory !== '' && <span className="min-w-0 truncate text-muted-foreground">{directory}/</span>}
            <span className={cn('max-w-full shrink-0 truncate', change === 'deleted' && 'line-through')}>
              {nameOf(path)}
            </span>
          </span>
          {binary ? (
            <span className="shrink-0 text-muted-foreground">binary</span>
          ) : (
            <Lines additions={additions} deletions={deletions} />
          )}
        </button>
        {change !== 'deleted' && (
          <IconButton
            label={`Show the whole file ${path}`}
            className="size-7"
            onClick={() => {
              const commit = range.kind === 'commit' ? { commit: range.commit } : {};
              go({ view: 'files', path: joined(repository, path), ...commit });
            }}
          >
            <FileText aria-hidden />
          </IconButton>
        )}
      </div>
      {open && (
        <div className="border-t border-border">
          {previousPath !== null && (
            <p className="px-3 py-2 text-xs wrap-anywhere text-muted-foreground">Was {previousPath}</p>
          )}
          {binary ? <Quiet>This is a binary file.</Quiet> : <Changes {...{ repository, range, file }} />}
        </div>
      )}
    </li>
  );
}

function Changes({
  repository,
  range,
  file: { path, previousPath },
}: {
  repository: string;
  range: ComparedRange;
  file: ComparedFile;
}) {
  const { org, session, preferences } = useWorkspaceContext();
  const diff = useWorkspace(org, session.id, { kind: 'diff', repository, range, path, previousPath });
  if (!diff.data) {
    return diff.isError ? (
      <Failed title="The changes could not be shown" query={diff} />
    ) : (
      <LoadingRows label={`Reading the changes of ${path}`} rows={4} />
    );
  }
  const { binary, text, truncated } = diff.data;
  if (binary) return <Quiet>This is a binary file.</Quiet>;
  return (
    <DiffView
      path={path}
      text={text}
      truncated={truncated}
      layout={preferences.layout}
      wrap={preferences.wrap}
    />
  );
}
