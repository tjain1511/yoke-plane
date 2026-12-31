import type { DirectoryEntry } from '@yoke/contracts';
import { cn } from '@yoke/ui';
import { ChevronRight, File, FileSymlink, Folder, FolderGit2, FolderOpen } from 'lucide-react';
import { type KeyboardEvent, useRef, useState } from 'react';
import { useDirectory } from '../../api/workspace-queries.ts';
import { Failed, LoadingRows, Quiet, changeName, ChangeLetter } from './parts.tsx';
import { directoryOf, joined } from './paths.ts';
import { useWorkspaceContext } from './workspace-context.ts';

export interface OpenDirectories {
  has: (path: string) => boolean;
  set: (path: string, open: boolean) => void;
}

const ITEM = '[role=treeitem]';
const pathOf = (element: Element | null | undefined) => element?.getAttribute('data-path') ?? null;

/** The directories of the workspace. Each asks for its contents when it is opened. */
export function FileTree({
  selected,
  directories,
  onSelect,
}: {
  selected: string | null;
  directories: OpenDirectories;
  onSelect: (path: string) => void;
}) {
  const { org, session, preferences } = useWorkspaceContext();
  const { ignored } = preferences;
  const root = useDirectory(org, session.id, { path: '', ignored }, { enabled: true });
  const tree = useRef<HTMLUListElement>(null);
  const [active, setActive] = useState<string | null>(null);

  const focus = (element: Element | null | undefined) => {
    const path = pathOf(element);
    if (path === null) return;
    setActive(path);
    (element as HTMLElement).focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const item = event.target instanceof Element ? event.target.closest(ITEM) : null;
    const path = pathOf(item);
    // A button in the tree handles its own keys.
    if (!item || path === null || event.target !== item) return;
    const items = [...(tree.current?.querySelectorAll(ITEM) ?? [])];
    const index = items.indexOf(item);
    const expanded = item.getAttribute('aria-expanded');
    if (event.key === 'ArrowDown') focus(items[index + 1]);
    else if (event.key === 'ArrowUp') focus(items[index - 1]);
    else if (event.key === 'Home') focus(items[0]);
    else if (event.key === 'End') focus(items.at(-1));
    else if (event.key === 'ArrowRight' && expanded === 'false') directories.set(path, true);
    else if (event.key === 'ArrowRight' && expanded === 'true') focus(items[index + 1]);
    else if (event.key === 'ArrowLeft' && expanded === 'true') directories.set(path, false);
    else if (event.key === 'ArrowLeft') focus(items.find((one) => pathOf(one) === directoryOf(path)));
    else if (event.key === 'Enter' || event.key === ' ') {
      (item.firstElementChild as HTMLElement | null)?.click();
    } else return;
    event.preventDefault();
  };
  if (!root.data) {
    return root.isError ? (
      <Failed title="The files could not be read" query={root} />
    ) : (
      <LoadingRows label="Reading the files" rows={10} />
    );
  }
  if (root.data.pages[0]?.total === 0) return <Quiet>The workspace is empty.</Quiet>;
  return (
    <ul
      ref={tree}
      role="tree"
      aria-label="Files of the workspace"
      className="py-1 text-sm"
      onKeyDown={onKeyDown}
      onFocus={({ target }) => {
        const path = pathOf(target.closest(ITEM));
        if (path !== null) setActive(path);
      }}
    >
      <Directory path="" depth={0} {...{ selected, directories, onSelect, active }} />
    </ul>
  );
}

interface LevelProps {
  depth: number;
  selected: string | null;
  /** The one that the Tab key reaches. Null: the first. */
  active: string | null;
  directories: OpenDirectories;
  onSelect: (path: string) => void;
}

function Directory({ path, ...level }: LevelProps & { path: string }) {
  const { org, session, preferences } = useWorkspaceContext();
  const { ignored } = preferences;
  const query = useDirectory(org, session.id, { path, ignored }, { enabled: true });
  const entries = query.data?.pages.flatMap((page) => page.entries);
  const missing = (query.data?.pages.at(-1)?.total ?? 0) - (entries?.length ?? 0);
  const { depth } = level;
  if (!entries) {
    return query.isError ? (
      <Note path={path} depth={depth} onPress={() => void query.refetch()}>
        This folder could not be read. Try again
      </Note>
    ) : (
      <Note path={path} depth={depth}>
        Reading the folder
      </Note>
    );
  }
  if (entries.length === 0) {
    return (
      <Note path={path} depth={depth}>
        Empty
      </Note>
    );
  }
  return (
    <>
      {entries.map((entry, index) => (
        <Entry
          key={entry.name}
          entry={entry}
          path={joined(path, entry.name)}
          first={depth === 0 && index === 0}
          {...level}
        />
      ))}
      {query.hasNextPage && (
        <Note path={path} depth={depth} onPress={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? 'Reading more' : `Show more (${missing.toLocaleString('en')} left)`}
        </Note>
      )}
    </>
  );
}

const indent = (depth: number) => ({
  paddingLeft: `calc(${String(depth)} * var(--space-unit) * 3.5 + var(--space-unit) * 2)`,
});
const itemClassName =
  'outline-none focus-visible:[&>div]:outline-2 focus-visible:[&>div]:-outline-offset-2 focus-visible:[&>div]:outline-ring';
const rowClassName = 'flex min-h-7 items-center gap-1.5 pr-3 pointer-coarse:min-h-11';

/** Something about a folder in place of its files. It is one of them for the keyboard. */
function Note({
  path,
  depth,
  onPress,
  children,
}: {
  path: string;
  depth: number;
  onPress?: () => void;
  children: string;
}) {
  return (
    <li
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={false}
      {...(!onPress && { 'aria-disabled': true })}
      // No file can have this path, and "one folder up" still works.
      data-path={joined(path, '…/')}
      tabIndex={-1}
      className={itemClassName}
    >
      <div
        className={cn(
          rowClassName,
          'text-xs text-muted-foreground',
          onPress && 'cursor-pointer hover:bg-accent',
        )}
        style={indent(depth)}
        onClick={onPress}
      >
        <span className="pl-5">{children}</span>
      </div>
    </li>
  );
}

/** A folder that somebody came for can be far down. */
const reveal = (item: HTMLElement | null) => {
  item?.scrollIntoView({ block: 'nearest' });
};

function Entry({
  entry,
  path,
  first,
  ...level
}: LevelProps & { entry: DirectoryEntry; path: string; first: boolean }) {
  const { depth, selected, active, directories, onSelect } = level;
  const { name, kind, mark, ignored, repository } = entry;
  const isDirectory = kind === 'directory';
  const open = isDirectory && directories.has(path);
  const canOpen = isDirectory || kind === 'file';
  const Icon = repository
    ? FolderGit2
    : isDirectory
      ? open
        ? FolderOpen
        : Folder
      : kind === 'link'
        ? FileSymlink
        : File;
  const notes = [
    mark && changeName(mark),
    ignored && 'ignored by git',
    repository && 'repository',
    !canOpen && 'not shown',
  ];
  // What is in a folder comes after it and not in it, so that its name is not that of everything below.
  return (
    <>
      <li
        ref={isDirectory && selected === path ? reveal : null}
        role="treeitem"
        aria-label={[name, ...notes.filter((note) => note !== false && note !== null)].join(', ')}
        aria-level={depth + 1}
        aria-selected={selected === path}
        {...(isDirectory && { 'aria-expanded': open })}
        data-path={path}
        tabIndex={active === path || (active === null && first) ? 0 : -1}
        className={itemClassName}
      >
        <div
          className={cn(
            rowClassName,
            'cursor-pointer transition-colors hover:bg-accent',
            selected === path && 'bg-accent font-medium',
            (ignored || !canOpen) && 'text-muted-foreground',
            !canOpen && 'cursor-default',
          )}
          style={indent(depth)}
          onClick={() => {
            if (isDirectory) directories.set(path, !open);
            else if (canOpen) onSelect(path);
          }}
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform',
              open && 'rotate-90',
              !isDirectory && 'invisible',
            )}
          />
          <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate" title={name}>
            {name}
          </span>
          {mark && <ChangeLetter change={mark} />}
        </div>
      </li>
      {open && <Directory path={path} {...level} depth={depth + 1} />}
    </>
  );
}
