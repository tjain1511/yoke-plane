import type { SessionListItem } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  SessionStatusGlyph,
  useChange,
} from '@yoke/ui';
import { Archive, Ellipsis, Pencil, Pin, PinOff } from 'lucide-react';
import { memo, useId } from 'react';
import { statusOf } from '../../sessions/session-status.ts';
import { useOrg } from '../org-context.ts';

export type SessionAction = 'rename' | 'pin' | 'archive';

export interface SessionRowProps {
  session: SessionListItem;
  /** Its page is showing. */
  isOpen: boolean;
  /** The one row that Tab stops at. The arrow keys go to the others. */
  isTabStop: boolean;
  onAction: (action: SessionAction, session: SessionListItem) => void;
}

/** What the list looks for to move the focus. */
export const rowLinkId = (sessionId: string) => `sidebar-session-${sessionId}`;

export const SessionRow = memo(function SessionRow({
  session,
  isOpen,
  isTabStop,
  onAction,
}: SessionRowProps) {
  const { slug, access } = useOrg();
  const { id, title, pinned, state } = session;
  const markId = useId();
  const status = statusOf(session, state, session.turnFailure);
  // Only once nothing goes on, and who has it open is reading it.
  const unread = session.unread && state === 'idle' && !isOpen;
  const detail = unread ? `New answer · ${status.detail}` : status.detail;
  const change = useChange(`${status.label} ${String(unread)}`);
  const tabIndex = isTabStop ? 0 : -1;
  return (
    <li
      {...change}
      className="arrive highlight group/row rounded-md hover:bg-accent has-aria-[current=page]:bg-accent has-[a:active]:bg-accent"
    >
      <Link
        id={rowLinkId(id)}
        data-session-row={id}
        to="/o/$orgSlug/sessions/$sessionId"
        params={{ orgSlug: slug, sessionId: id }}
        // The mark gives way to the menu under a pointer, so the link says what it means.
        title={`${title}\n${detail}`}
        tabIndex={tabIndex}
        aria-describedby={markId}
        className={cn(
          'flex h-8 items-center rounded-md pr-9 pl-2.5 text-sm text-foreground focus-visible:-outline-offset-2',
          'pointer-coarse:h-11 pointer-coarse:pr-18',
        )}
      >
        <span className={cn('truncate', unread && 'font-medium')}>{title}</span>
      </Link>
      <span id={markId} hidden>
        {detail}
      </span>
      <span
        className={cn(
          'pointer-events-none absolute inset-y-0 right-2 flex items-center pointer-coarse:right-11',
          // The menu takes its place, unless there is room for both.
          'pointer-fine:group-focus-within/row:invisible pointer-fine:group-hover/row:invisible pointer-fine:group-has-data-[state=open]/row:invisible',
        )}
      >
        <SessionStatusGlyph status={status} unread={unread} size="md" />
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            label={`Actions for ${title}`}
            tabIndex={tabIndex}
            className={cn(
              'absolute inset-y-0 right-1 my-auto pointer-coarse:right-0 size-7 text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2',
              'opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100',
            )}
          >
            <Ellipsis aria-hidden />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem
            onSelect={() => {
              onAction('pin', session);
            }}
          >
            {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
            {pinned ? 'Unpin' : 'Pin'}
          </DropdownMenuItem>
          {/* Viewers read. The sessions here are their own, from when they had another role. */}
          {access.createSessions && (
            <>
              <DropdownMenuItem
                onSelect={() => {
                  onAction('rename', session);
                }}
              >
                <Pencil aria-hidden />
                Rename…
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  onAction('archive', session);
                }}
              >
                <Archive aria-hidden />
                Archive…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
});
