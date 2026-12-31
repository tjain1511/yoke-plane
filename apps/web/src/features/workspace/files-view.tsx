import { cn, IconButton, Input } from '@yoke/ui';
import { EyeOff, Eye, FileSearch, X } from 'lucide-react';
import { type Dispatch, type SetStateAction, useEffect, useMemo, useState } from 'react';
import { useWorkspace } from '../../api/workspace-queries.ts';
import { useDebounced } from '../../lib/use-debounced.ts';
import { FileTree, type OpenDirectories } from './file-tree.tsx';
import { FileView } from './file-view.tsx';
import { Failed, LoadingRows, Quiet, Toolbar, Unavailable } from './parts.tsx';
import { directoriesAbove, directoryOf, nameOf } from './paths.ts';
import { useWorkspaceContext } from './workspace-context.ts';

/** What was opened and closed by hand, kept while the page is open. */
export type Opened = ReadonlyMap<string, boolean>;

/** The files of the workspace: the tree, and beside it the one that is read. */
export function FilesView({
  opened,
  onOpened,
}: {
  opened: Opened;
  onOpened: Dispatch<SetStateAction<Opened>>;
}) {
  const { outputs, place, go, preferences, prefer } = useWorkspaceContext();
  const { path = '', folder = '', commit, line } = place;
  const [text, setText] = useState('');
  const directories = useMemo<OpenDirectories>(() => {
    const above = new Set(directoriesAbove(path));
    return {
      has: (directory) => opened.get(directory) ?? above.has(directory),
      set: (directory, open) => {
        onOpened(new Map(opened).set(directory, open));
      },
    };
  }, [opened, onOpened, path]);
  // Once for each folder that somebody came for, so that it can be closed again.
  useEffect(() => {
    if (folder === '') return;
    const above = [...directoriesAbove(folder), folder];
    onOpened((before) => new Map([...before, ...above.map((one) => [one, true] as const)]));
  }, [folder, onOpened]);
  if (!outputs.files.available) return <Unavailable />;
  const select = (chosen: string) => {
    onOpened(new Map([...opened, ...directoriesAbove(chosen).map((one) => [one, true] as const)]));
    go({ view: 'files', path: chosen });
  };
  const { ignored } = preferences;
  return (
    <div className="flex min-h-0 flex-1">
      <div
        className={cn(
          'flex min-h-0 w-full min-w-0 flex-col @3xl:w-72 @3xl:shrink-0 @3xl:border-r @3xl:border-border',
          path !== '' && '@max-3xl:hidden',
        )}
      >
        <Toolbar label="Files">
          <div className="relative min-w-0 flex-1">
            <Input
              type="search"
              aria-label="Find a file"
              placeholder="Find a file"
              value={text}
              className="h-8 text-xs pointer-coarse:pr-10 [&::-webkit-search-cancel-button]:hidden"
              onChange={(event) => {
                setText(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || text === '') return;
                event.stopPropagation();
                setText('');
              }}
            />
            {text !== '' && (
              <IconButton
                label="Show all files"
                className="absolute inset-y-0 right-0 my-auto size-7"
                onClick={() => {
                  setText('');
                }}
              >
                <X aria-hidden />
              </IconButton>
            )}
          </div>
          <IconButton
            label="Show what git ignores"
            aria-pressed={ignored}
            variant={ignored ? 'secondary' : 'ghost'}
            className="size-7"
            onClick={() => {
              prefer({ ignored: !ignored });
            }}
          >
            {ignored ? <Eye aria-hidden /> : <EyeOff aria-hidden />}
          </IconButton>
        </Toolbar>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {text.trim() === '' ? (
            <FileTree selected={path || folder || null} directories={directories} onSelect={select} />
          ) : (
            <Found text={text.trim()} selected={path} onSelect={select} />
          )}
        </div>
      </div>
      {path === '' ? (
        <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground @max-3xl:hidden">
          <FileSearch aria-hidden className="size-6" />
          Choose a file to read it here.
        </div>
      ) : (
        <FileView
          key={`${path} ${commit ?? ''} ${String(line)}`}
          path={path}
          commit={commit ?? null}
          line={line ?? null}
          onBack={() => {
            go({ view: 'files' });
          }}
        />
      )}
    </div>
  );
}

/** The files whose path has these letters in it. */
function Found({
  text,
  selected,
  onSelect,
}: {
  text: string;
  selected: string;
  onSelect: (path: string) => void;
}) {
  const { org, session, preferences } = useWorkspaceContext();
  const wanted = useDebounced(text);
  const { ignored } = preferences;
  const found = useWorkspace(org, session.id, { kind: 'search', text: wanted, ignored }, { keep: true });
  if (!found.data) {
    return found.isError ? (
      <Failed title="The search did not work" query={found} />
    ) : (
      <LoadingRows label="Searching" />
    );
  }
  const { paths, truncated } = found.data;
  return (
    <>
      <p role="status" className={cn(paths.length > 0 && 'sr-only', 'p-4 text-sm text-muted-foreground')}>
        {paths.length === 0 ? 'No file has this in its path.' : `${String(paths.length)} files found`}
      </p>
      <ul aria-label="Files found" className="py-1">
        {paths.map((path) => (
          <li key={path}>
            <button
              type="button"
              aria-current={path === selected || undefined}
              className="grid min-h-10 w-full px-3 py-1 text-left hover:bg-accent focus-visible:-outline-offset-2 aria-[current]:bg-accent"
              onClick={() => {
                onSelect(path);
              }}
            >
              <span className="truncate text-sm">{nameOf(path)}</span>
              <span className="truncate text-xs text-muted-foreground">{directoryOf(path)}</span>
            </button>
          </li>
        ))}
      </ul>
      {truncated && <Quiet>There may be more. Type more letters to find them.</Quiet>}
    </>
  );
}
