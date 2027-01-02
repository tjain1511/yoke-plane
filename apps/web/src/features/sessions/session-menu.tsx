import { Link } from '@tanstack/react-router';
import {
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
} from '@yoke/ui';
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  ArrowRightLeft,
  CheckCheck,
  CircleStop,
  Eraser,
  Ellipsis,
  ExternalLink,
  Link2,
  type LucideIcon,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Power,
  Trash2,
} from 'lucide-react';
import { Fragment, type ReactElement } from 'react';
import { sessionAccess } from '../../lib/access.ts';
import { useOrg } from '../shell/org-context.ts';
import { type ActionSession, actionsOf, obstacleOf, type SessionAction } from './session-actions.ts';

const LOOKS: Record<SessionAction, readonly [string, LucideIcon]> = {
  open: ['Open', ArrowRight],
  open_tab: ['Open in new tab', ExternalLink],
  copy_link: ['Copy link', Link2],
  pin: ['Pin', Pin],
  unpin: ['Unpin', PinOff],
  mark_read: ['Mark as read', CheckCheck],
  rename: ['Rename…', Pencil],
  stop: ['Stop the agent', CircleStop],
  wake: ['Wake machine', Play],
  start_machine: ['Start machine', Play],
  pause: ['Pause machine', Pause],
  clear: ['Clear conversation…', Eraser],
  move: ['Move to another provider…', ArrowRightLeft],
  archive: ['Archive…', Archive],
  reopen: ['Reopen', ArchiveRestore],
  end: ['End session…', Power],
  delete: ['Delete session…', Trash2],
};

const DROPDOWN = { Item: DropdownMenuItem, Separator: DropdownMenuSeparator };
const CONTEXT = { Item: ContextMenuItem, Separator: ContextMenuSeparator };

export interface SessionMenuProps<T extends ActionSession = ActionSession> {
  session: T;
  /** Its page is showing. */
  isOpen?: boolean;
  onAction: (action: SessionAction, session: T) => void;
}

/** Everything that the product can do with a session, the same wherever a session is shown. */
function SessionMenuItems<T extends ActionSession>({
  session,
  isOpen = false,
  onAction,
  parts: { Item, Separator },
}: SessionMenuProps<T> & { parts: typeof DROPDOWN | typeof CONTEXT }) {
  const { slug, me, organization } = useOrg();
  const access = sessionAccess(organization.role, me.user.id, session);
  return actionsOf(session, access, isOpen).map((group, index) => (
    <Fragment key={group.join()}>
      {index > 0 && <Separator />}
      {group.map((action) => {
        const [label, Icon] = LOOKS[action];
        const className = 'pointer-coarse:min-h-11';
        if (action === 'open' || action === 'open_tab') {
          return (
            <Item key={action} asChild className={className}>
              <Link
                to="/o/$orgSlug/sessions/$sessionId"
                params={{ orgSlug: slug, sessionId: session.id }}
                {...(action === 'open_tab' && { target: '_blank', rel: 'noopener' })}
              >
                <Icon aria-hidden />
                {label}
              </Link>
            </Item>
          );
        }
        const obstacle = obstacleOf(action, session);
        return (
          <Item
            key={action}
            className={className}
            destructive={action === 'end' || action === 'delete'}
            disabled={obstacle !== null}
            onSelect={() => {
              onAction(action, session);
            }}
          >
            <Icon aria-hidden />
            <span className="grid">
              {label}
              {obstacle !== null && <span className="text-xs">{obstacle}</span>}
            </span>
          </Item>
        );
      })}
    </Fragment>
  ));
}

export interface SessionMenuButtonProps<T extends ActionSession> extends SessionMenuProps<T> {
  /** For `useSessionActions`, which gives the focus back to what has this ID. */
  row?: string;
  align?: 'start' | 'end';
  tabIndex?: number;
  className?: string;
}

export function SessionMenuButton<T extends ActionSession>({
  row,
  align = 'end',
  tabIndex,
  className,
  ...menu
}: SessionMenuButtonProps<T>) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          label={`More options for ${menu.session.title}`}
          data-session-row={row}
          tabIndex={tabIndex}
          className={cn('size-8', className)}
        >
          <Ellipsis aria-hidden />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align}>
        <SessionMenuItems {...menu} parts={DROPDOWN} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface SessionContextMenuProps<T extends ActionSession> extends SessionMenuProps<T> {
  disabled?: boolean;
  /** Called once the menu is gone, because the place of a right click cannot have the focus. */
  onFocusBack: () => void;
  /** One element: the row. */
  children: ReactElement;
}

/** The same menu for a right click and a long press anywhere on a row. */
export function SessionContextMenu<T extends ActionSession>({
  disabled = false,
  onFocusBack,
  children,
  ...menu
}: SessionContextMenuProps<T>) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={disabled}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        aria-label={`More options for ${menu.session.title}`}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onFocusBack();
        }}
      >
        <SessionMenuItems {...menu} parts={CONTEXT} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
