import type { SessionListItem } from '@yoke/contracts';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  Alert,
  Avatar,
  Button,
  Card,
  Checkbox,
  cn,
  EmptyState,
  ErrorState,
  PageHeader,
  Pagination,
  RelativeTime,
  Segments,
  SessionStatusBadge,
  Skeleton,
  useArrivals,
  useChange,
  useGlide,
} from '@yoke/ui';
import { Archive, ListChecks, Pin } from 'lucide-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import type { SessionFilter } from '../../api/client.ts';
import { useAllSessions, useSessionDeletions, useSessions } from '../../api/queries.ts';
import { shortId } from '../../lib/format.ts';
import { useCursorPages } from '../../lib/use-cursor-pages.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { useNow } from '../../lib/use-now.ts';
import { PullRequestBadge } from '../git/pull-request-badge.tsx';
import { repositoriesOf } from '../git/repositories.ts';
import { NewChatButton } from '../new-chat/new-chat-button.tsx';
import { useOrg } from '../shell/org-context.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { SelectionBar } from './selection-bar.tsx';
import type { SessionAction } from './session-actions.ts';
import { SessionContextMenu, SessionMenuButton } from './session-menu.tsx';
import type { SessionSearch } from './session-search.ts';
import { statusOf } from './session-status.ts';
import { useSelection } from './use-selection.ts';
import { useSessionActions } from './use-session-actions.tsx';
import { isWorkAtRisk, WorkAtRisk } from './work-at-risk.tsx';

export function SessionsPage() {
  useDocumentTitle('All sessions');
  const { access } = useOrg();
  const search = useSearch({ from: '/o/$orgSlug/sessions' });
  const navigate = useNavigate({ from: '/o/$orgSlug/sessions' });
  const update = (change: SessionSearch) => {
    void navigate({ to: '.', search: (previous) => ({ ...previous, ...change }), replace: true });
  };

  const owner = access.readAllSessions && search.owner === 'all' ? 'all' : 'me';
  const status = search.status ?? 'open';
  const [selecting, setSelecting] = useState(false);
  const selectButton = useRef<HTMLButtonElement>(null);
  const startSession = access.createSessions ? <NewChatButton /> : null;

  return (
    <>
      <PageHeader
        title="All sessions"
        description="Conversations with agents, each on its own machine."
        actions={startSession}
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segments
          label="Status"
          value={status}
          options={[
            ['open', 'Open'],
            ['archived', 'Archived'],
          ]}
          onChange={(value) => {
            update({ status: value });
          }}
        />
        {access.readAllSessions && (
          <Segments
            label="Owner"
            value={owner}
            options={[
              ['me', 'Mine'],
              ['all', 'Everyone’s'],
            ]}
            onChange={(value) => {
              update({ owner: value });
            }}
          />
        )}
        <Button
          ref={selectButton}
          variant={selecting ? 'secondary' : 'ghost'}
          aria-pressed={selecting}
          className="ml-auto pointer-coarse:h-11"
          onClick={() => {
            setSelecting(!selecting);
          }}
        >
          <ListChecks aria-hidden />
          Select
        </Button>
      </div>
      <Deletions owner={owner} />
      {/* Another filter is another list, so the page number starts again. */}
      <SessionList
        key={`${owner} ${status}`}
        query={{ owner, status }}
        emptyAction={startSession}
        selecting={selecting}
        onStopSelecting={() => {
          setSelecting(false);
          selectButton.current?.focus();
        }}
      />
    </>
  );
}

/** Deleted sessions are in no list, so this says that their machines are still being removed. */
function Deletions({ owner }: { owner: 'me' | 'all' }) {
  const { slug } = useOrg();
  const { data } = useSessionDeletions(slug, owner);
  if (!data || data.deleting === 0) return null;
  const count = (number: number) => `${String(number)} deleted ${number === 1 ? 'session' : 'sessions'}`;
  return data.delayed > 0 ? (
    <Alert variant="warning" className="mb-4" title={`${count(data.delayed)} may still have a machine`}>
      The provider has not removed it yet. This is tried again until it works, and the machine can cost money
      until then.
    </Alert>
  ) : (
    <p role="status" className="mb-4 text-sm text-muted-foreground">
      Removing what is left of {count(data.deleting)}.
    </p>
  );
}

function SessionList({
  query,
  emptyAction,
  selecting,
  onStopSelecting,
}: {
  query: Omit<SessionFilter, 'cursor'>;
  emptyAction: ReactNode;
  selecting: boolean;
  onStopSelecting: () => void;
}) {
  const { slug } = useOrg();
  const { cursor, pageNumber, controls } = useCursorPages();
  const sessions = useSessions(slug, { ...query, cursor });
  const now = useNow();
  const arrivals = useArrivals(sessions.data !== undefined);
  const items = sessions.data?.items ?? [];
  const list = useRef<HTMLUListElement>(null);
  const glide = useGlide(list);
  const { act, dialogs, focusRow } = useSessionActions({ sessions: items, container: list });
  const selection = useSelection(items);
  const all = useAllSessions(slug);

  if (sessions.isPending) return <SessionListSkeleton />;
  // A failed refresh keeps the list on screen.
  if (!sessions.data) {
    return (
      <ErrorState
        headingAs="h2"
        title="The sessions could not be loaded"
        message={errorMessage(sessions.error)}
        retrying={sessions.isFetching}
        onRetry={() => {
          void sessions.refetch();
        }}
      />
    );
  }
  const { onPrevious, onNext } = controls(sessions.data.nextCursor);
  const isEmpty = items.length === 0 && pageNumber === 1;
  return (
    <>
      <div className="grid animate-fade-in gap-4">
        {isEmpty ? (
          <NoSessions archived={query.status === 'archived'} action={emptyAction} />
        ) : (
          <Card className="block overflow-hidden py-0">
            <ul ref={glide} {...arrivals} aria-label="Sessions" className="relative divide-y divide-border">
              {items.map((session) => (
                <SessionRow
                  key={session.id}
                  session={session}
                  now={now}
                  showOwner={query.owner === 'all'}
                  onAction={act}
                  onFocusBack={focusRow}
                  selection={
                    selecting
                      ? {
                          isSelected: selection.has(session.id),
                          onToggle: (toHere) => {
                            selection.toggle(session.id, toHere);
                          },
                        }
                      : null
                  }
                />
              ))}
            </ul>
          </Card>
        )}
        {(onPrevious ?? onNext) && (
          <Pagination label="Session pages" onPrevious={onPrevious} onNext={onNext}>
            Page {pageNumber}
          </Pagination>
        )}
        {selecting && (
          <SelectionBar
            items={items}
            selected={selection.selected}
            onSelect={selection.select}
            readAll={(onPrevious ?? onNext) ? () => all.mutateAsync(query) : undefined}
            archived={query.status === 'archived'}
            onDone={onStopSelecting}
          />
        )}
      </div>
      {dialogs}
    </>
  );
}

function NoSessions({ archived, action }: { archived: boolean; action: ReactNode }) {
  return archived ? (
    <EmptyState
      headingAs="h2"
      icon={Archive}
      title="Nothing archived"
      description="Archived sessions keep their conversation and can be reopened."
    />
  ) : (
    <EmptyState
      headingAs="h2"
      brand
      title="No sessions yet"
      description="A session is a conversation with an agent on its own machine."
      action={action}
    />
  );
}

interface SessionRowProps {
  session: SessionListItem;
  now: number;
  showOwner: boolean;
  onAction: (action: SessionAction, session: SessionListItem) => void;
  /** Puts the focus on the button of the row. */
  onFocusBack: (sessionId: string) => void;
  /** Null: rows are opened, not chosen. */
  selection: { isSelected: boolean; onToggle: (toHere: boolean) => void } | null;
}

function SessionRow({ session, now, showOwner, onAction, onFocusBack, selection }: SessionRowProps) {
  const { slug, me } = useOrg();
  const { machine } = session;
  const pullRequests = repositoriesOf(session).flatMap(({ pullRequest }) => pullRequest ?? []);
  // There is room for one: the one that still wants something.
  const pullRequest = pullRequests.find(({ state }) => state === 'open') ?? pullRequests[0];
  const statusId = useId();
  const checkboxId = useId();
  /** Whether Shift was down when the row was pressed. The checkbox itself does not say. */
  const isRange = useRef(false);
  const status = statusOf(session, session.state, session.turnFailure);
  const change = useChange(status.label);
  // Without a name they have left the organization.
  const owner = session.owner?.displayName ?? `Former member ${shortId(session.ownerUserId)}`;
  return (
    <SessionContextMenu
      session={session}
      disabled={selection !== null}
      onAction={onAction}
      onFocusBack={() => {
        onFocusBack(session.id);
      }}
    >
      <li
        {...change}
        className={cn(
          'arrive highlight group/row flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 hover:bg-muted/60 has-[a:active]:bg-muted lg:flex-nowrap',
          // The place of the button stays, so that nothing moves when rows are chosen instead.
          'lg:pr-14',
          selection && 'select-none',
          selection?.isSelected && 'bg-muted/50',
        )}
        onPointerDownCapture={({ shiftKey }) => {
          isRange.current = shiftKey;
        }}
        onKeyDownCapture={({ shiftKey }) => {
          isRange.current = shiftKey;
        }}
      >
        <div
          className={cn(
            'flex min-w-0 flex-1 basis-full items-center gap-3 lg:basis-0',
            // The button is in the corner until everything is on one line.
            !selection && 'max-lg:pr-10',
          )}
        >
          {selection && (
            <Checkbox
              id={checkboxId}
              aria-label={`Select ${session.title}`}
              checked={selection.isSelected}
              // Above the label that covers the row.
              className="z-1"
              onCheckedChange={() => {
                selection.onToggle(isRange.current);
              }}
            />
          )}
          <div className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <Link
                to="/o/$orgSlug/sessions/$sessionId"
                params={{ orgSlug: slug, sessionId: session.id }}
                // The link covers the row, so its tooltip is the one of the whole row, status included.
                title={`${session.title}\n${status.detail}`}
                aria-describedby={statusId}
                // The whole row is the target; the link itself stays the only control in it.
                className="truncate rounded-sm font-medium after:absolute after:inset-0"
              >
                {session.title}
              </Link>
              {/* Over the link, so that a press anywhere chooses the row. The link still opens it with Enter. */}
              {selection && <label htmlFor={checkboxId} className="absolute inset-0" />}
              {session.pinned && (
                <span title="Pinned" className="shrink-0 text-muted-foreground">
                  <Pin aria-hidden className="size-3.5" />
                  <span className="sr-only">Pinned</span>
                </span>
              )}
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <span className="shrink-0">{HARNESS_NAMES[session.harness]}</span>
              {showOwner && (
                <>
                  <span aria-hidden>·</span>
                  <Avatar decorative size="xs" name={owner} />
                  <span className="truncate" title={session.owner?.email}>
                    {session.ownerUserId === me.user.id ? 'You' : owner}
                  </span>
                </>
              )}
            </span>
          </div>
          {pullRequest && <PullRequestBadge pullRequest={pullRequest} />}
        </div>
        {/* The status, and right after it whether its machine ends soon. */}
        <div className="flex min-h-7 items-center gap-1.5 lg:w-44">
          <SessionStatusBadge status={status} />
          <span id={statusId} hidden>
            {status.detail}
          </span>
          {isWorkAtRisk(machine, now) && <WorkAtRisk machine={machine} />}
        </div>
        <RelativeTime
          value={session.lastActivityAt}
          className="ml-auto text-xs whitespace-nowrap text-muted-foreground lg:w-24 lg:text-right"
        />
        {!selection && (
          <SessionMenuButton
            session={session}
            row={session.id}
            onAction={onAction}
            className={cn(
              'absolute top-2 right-2 text-muted-foreground hover:text-foreground lg:inset-y-0 lg:right-3 lg:my-auto pointer-coarse:size-11 max-lg:pointer-coarse:top-1 max-lg:pointer-coarse:right-1',
              'opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100',
            )}
          />
        )}
      </li>
    </SessionContextMenu>
  );
}

function SessionListSkeleton() {
  return (
    <Card role="status" aria-busy="true" className="gap-0 divide-y divide-border py-0">
      <span className="sr-only">Loading sessions</span>
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 lg:flex-nowrap">
          <div className="grid flex-1 basis-full gap-2 lg:basis-0">
            <Skeleton className="w-1/2" />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="h-5 w-24 lg:mr-20" />
          <Skeleton className="ml-auto h-3 w-20" />
        </div>
      ))}
    </Card>
  );
}
