import type { SessionListItem, UpdateSession } from '@yoke/contracts';
import { useParams } from '@tanstack/react-router';
import {
  BrandMark,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  IconButton,
  ScrollEdge,
  Skeleton,
  toast,
  useArrivals,
  useGlide,
} from '@yoke/ui';
import { ListFilter } from 'lucide-react';
import { type KeyboardEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../../../api/api-error.ts';
import { usePinSession, useProjects, useSidebarSessions, useUpdateSession } from '../../../api/queries.ts';
import { useOrg } from '../org-context.ts';
import { ArchiveSessionDialog, RenameSessionDialog } from './session-dialogs.tsx';
import { groupByDay, groupByProject, type SessionGroup } from './session-groups.ts';
import { type SessionAction, SessionRow } from './session-row.tsx';
import type { SidebarPreferences } from './sidebar-preferences.ts';

type Grouping = SidebarPreferences['grouping'];

/** How near to the end of the list the next page is asked for, in pixels. */
const NEAR_END = 320;

export interface SessionNavProps {
  grouping: Grouping;
  onGroupingChange: (grouping: Grouping) => void;
}

/** The person's own sessions: the pinned ones, then the others by day or by project. */
export function SessionNav({ grouping, onGroupingChange }: SessionNavProps) {
  const { slug } = useOrg();
  const headingId = useId();
  const { pinned, others } = useSidebarSessions(slug);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage, dataUpdatedAt } = others;
  const scroller = useRef<HTMLDivElement>(null);

  const loadMore = useCallback(() => {
    const element = scroller.current;
    if (!element || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  // A page can be shorter than the space for it.
  useEffect(loadMore, [loadMore, dataUpdatedAt]);

  const pages = others.data?.pages;
  const arrivals = useArrivals(pages !== undefined && pinned.data !== undefined);
  const failed = (!pages && others.isError) || (!pinned.data && pinned.isError);
  return (
    <section aria-labelledby={headingId} className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center justify-between pr-3 pl-4.5">
        <h2 id={headingId} className="text-xs font-medium text-muted-foreground">
          Sessions
        </h2>
        <GroupingMenu grouping={grouping} onChange={onGroupingChange} />
      </div>
      <div
        ref={scroller}
        {...arrivals}
        onScroll={loadMore}
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
      >
        <ScrollEdge className="-mx-2" />
        {pages && pinned.data ? (
          <SessionLists
            pinned={pinned.data.items}
            others={pages.flatMap(({ items }) => items)}
            grouping={grouping}
            now={dataUpdatedAt}
          />
        ) : failed ? (
          <Problem
            text="Your sessions could not be loaded."
            onRetry={() => {
              void pinned.refetch();
              void others.refetch();
            }}
          />
        ) : (
          <div role="status" aria-busy="true">
            <span className="sr-only">Loading your sessions</span>
            <div aria-hidden className="h-7" />
            <SkeletonRows />
          </div>
        )}
        {isFetchingNextPage && <SkeletonRows count={2} />}
        {isFetchNextPageError && (
          <Problem
            text="More sessions could not be loaded."
            onRetry={() => {
              void fetchNextPage();
            }}
          />
        )}
      </div>
    </section>
  );
}

function GroupingMenu({ grouping, onChange }: { grouping: Grouping; onChange: (next: Grouping) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label="Group sessions" className="size-7 text-muted-foreground">
          <ListFilter aria-hidden />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Group by</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={grouping}
          onValueChange={(value) => {
            onChange(value === 'project' ? 'project' : 'day');
          }}
        >
          <DropdownMenuRadioItem value="day">Day</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="project">Project</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface SessionListsProps {
  pinned: SessionListItem[];
  others: SessionListItem[];
  grouping: Grouping;
  /** When the list was read. */
  now: number;
}

function SessionLists({ pinned, others, grouping, now }: SessionListsProps) {
  if (pinned.length + others.length === 0) {
    return (
      <div className="grid justify-items-center gap-3 px-4 pt-10 text-center text-sm text-muted-foreground">
        <BrandMark size="lg" variant="mono" className="text-muted-foreground/40" />
        Your chats will show here.
      </div>
    );
  }
  const pinnedGroup = { key: 'pinned', label: 'Pinned', sessions: pinned };
  const top = pinned.length > 0 ? [pinnedGroup] : [];
  return grouping === 'project' ? (
    <ByProject top={top} others={others} />
  ) : (
    <Groups groups={[...top, ...groupByDay(others, now)]} />
  );
}

function ByProject({ top, others }: { top: SessionGroup[]; others: SessionListItem[] }) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  return <Groups groups={[...top, ...groupByProject(others, projects.data?.items ?? [])]} />;
}

/** One ref for two. */
const mergeRefs =
  (
    own: { current: HTMLDivElement | null },
    other: (element: HTMLDivElement | null) => (() => void) | undefined,
  ) =>
  (element: HTMLDivElement | null) => {
    own.current = element;
    const stop = other(element);
    return () => {
      own.current = null;
      stop?.();
    };
  };

/** One stop for Tab, at the open session or where the person was last. The arrow keys move between rows. */
function Groups({ groups }: { groups: SessionGroup[] }) {
  const { slug } = useOrg();
  const { sessionId: openId } = useParams({ strict: false });
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const glide = useGlide();
  const list = useMemo(() => mergeRefs(container, glide), [glide]);
  const pin = usePinSession(slug);
  const update = useUpdateSession(slug);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ action: 'rename' | 'archive'; session: SessionListItem } | null>(
    null,
  );
  /** The row that gets the focus after the dialog: another one when its session has left the list. */
  const focusNext = useRef<string | undefined>(undefined);

  const sessions = groups.flatMap((group) => group.sessions);
  const has = (wanted: string | null | undefined) => sessions.some((session) => session.id === wanted);
  const tabStop = has(focusedId) ? focusedId : has(openId) ? openId : sessions[0]?.id;

  const act = useCallback(
    (action: SessionAction, session: SessionListItem) => {
      if (action !== 'pin') {
        setDialog({ action, session });
        return;
      }
      pin.mutate(
        { session, pinned: !session.pinned },
        {
          onError: (error) => {
            toast({
              variant: 'destructive',
              title: session.pinned ? 'The session is still pinned' : 'The session was not pinned',
              description: errorMessage(error),
            });
          },
        },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the mutation is another object every time
    [pin.mutate],
  );

  /** The list has changed already. On failure it is as it was, and a message says so. */
  const change = async (session: SessionListItem, to: UpdateSession, failure: string): Promise<boolean> => {
    try {
      // Not with callbacks: on a phone the list may be closed before the answer is there.
      await update.mutateAsync({ sessionId: session.id, change: to });
      return true;
    } catch (error) {
      toast({
        variant: 'destructive',
        title: failure,
        description: errorMessage(error),
        action: {
          label: 'Try again',
          hint: 'Open the menu of the session in the list',
          onSelect: () => {
            void change(session, to, failure);
          },
        },
      });
      return false;
    }
  };
  const archive = async (session: SessionListItem) => {
    if (!(await change(session, { status: 'archived' }, 'The session was not archived'))) return;
    toast({
      variant: 'success',
      title: 'Session archived',
      description: session.title,
      action: {
        label: 'Undo',
        hint: 'Reopen it under All sessions',
        onSelect: () => {
          void change(session, { status: 'open' }, 'The session was not reopened');
        },
      },
    });
  };

  const closeDialog = (leaves = false) => {
    if (!dialog) return;
    const rows = [...(container.current?.querySelectorAll<HTMLElement>('[data-session-row]') ?? [])];
    const at = rows.findIndex(({ dataset }) => dataset['sessionRow'] === dialog.session.id);
    focusNext.current = leaves ? (rows[at + 1] ?? rows[at - 1])?.id : rows[at]?.id;
    setDialog(null);
  };
  const focusBack = () => {
    const row = focusNext.current === undefined ? null : document.getElementById(focusNext.current);
    (row ?? document.getElementById('content'))?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const { target, currentTarget, key } = event;
    // Also gets the keys of the menus, which are elsewhere on the page.
    if (!(target instanceof Element) || !currentTarget.contains(target)) return;
    const rows = [...currentTarget.querySelectorAll<HTMLElement>('[data-session-row]')];
    const at = rows.findIndex((row) => row.closest('li')?.contains(target));
    // On the button of the menu, the arrow down opens it.
    if (at < 0 || (target.matches('[aria-haspopup]') && key === 'ArrowDown')) return;
    const targets: Record<string, number> = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: rows.length - 1,
    };
    const next = targets[key];
    if (next === undefined) return;
    event.preventDefault();
    rows[next]?.focus();
  };

  return (
    <>
      <div
        ref={list}
        // A column of a set width, so that a long title is cut off and does not widen the list.
        className="relative grid animate-fade-in grid-cols-1 gap-3"
        onKeyDown={onKeyDown}
        onFocus={({ target }) => {
          const row = target.closest('li')?.querySelector<HTMLElement>('[data-session-row]');
          if (row?.dataset['sessionRow']) setFocusedId(row.dataset['sessionRow']);
        }}
      >
        {groups.map((group, index) => (
          <div key={group.key}>
            <h3
              id={`${id}-${String(index)}`}
              className="flex h-7 items-center px-2.5 text-xs text-muted-foreground"
            >
              <span className="truncate">{group.label}</span>
            </h3>
            <ul aria-labelledby={`${id}-${String(index)}`} className="grid grid-cols-1 gap-px">
              {group.sessions.map((session) => (
                <SessionRow
                  key={session.id}
                  session={session}
                  isOpen={session.id === openId}
                  isTabStop={session.id === tabStop}
                  onAction={act}
                />
              ))}
            </ul>
          </div>
        ))}
      </div>
      {dialog?.action === 'rename' && (
        <RenameSessionDialog
          session={dialog.session}
          onClose={closeDialog}
          onFocusBack={focusBack}
          onSave={(title) => {
            void change(dialog.session, { title }, 'The session was not renamed');
          }}
        />
      )}
      {dialog?.action === 'archive' && (
        <ArchiveSessionDialog
          session={dialog.session}
          onClose={closeDialog}
          onFocusBack={focusBack}
          onArchive={() => {
            closeDialog(true);
            void archive(dialog.session);
          }}
        />
      )}
    </>
  );
}

const WIDTHS = ['w-4/5', 'w-3/5', 'w-11/12', 'w-1/2', 'w-3/4', 'w-2/3'];

/** As high as the rows that take their place. */
function SkeletonRows({ count = WIDTHS.length }: { count?: number }) {
  return (
    <div aria-hidden className="grid gap-px">
      {WIDTHS.slice(0, count).map((width) => (
        <div key={width} className="flex h-8 items-center px-2.5 pointer-coarse:h-11">
          <Skeleton className={`h-3 ${width}`} />
        </div>
      ))}
    </div>
  );
}

function Problem({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className="grid justify-items-start gap-2 px-2.5 py-2 text-sm text-muted-foreground">
      {text}
      <Button size="sm" variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
