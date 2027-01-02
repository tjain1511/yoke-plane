import type { Session, UpdateSession } from '@yoke/contracts';
import { useNavigate, useParams, useRouter } from '@tanstack/react-router';
import { toast } from '@yoke/ui';
import { type RefObject, useCallback, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import {
  useMarkSessionSeen,
  usePauseMachine,
  usePinSession,
  useStopTurn,
  useUpdateSession,
  useWakeMachine,
} from '../../api/queries.ts';
import { ClearConversationDialog } from '../chat/clear-dialog.tsx';
import { MoveDialog } from '../chat/move-dialog.tsx';
import { StartMachineDialog } from '../machine/start-machine-dialog.tsx';
import { useOrg } from '../shell/org-context.ts';
import {
  ArchiveSessionDialog,
  DeleteSessionDialog,
  EndSessionDialog,
  RenameSessionDialog,
} from '../shell/sidebar/session-dialogs.tsx';
import { type ActionSession, isBusy, moveObstacle, type SessionAction } from './session-actions.ts';

type DialogAction = 'rename' | 'move' | 'archive' | 'end' | 'delete' | 'clear' | 'start_machine';

/** A change that shows at once, and can be taken back. */
interface Change {
  send: () => Promise<unknown>;
  done: string;
  failed: string;
  undo?: Change;
}

export interface SessionActionsOptions {
  /** Those on the screen now, so that a dialog which is open follows them. */
  sessions: readonly ActionSession[];
  /** Around the rows. What gets the focus in each has its ID as `data-session-row`. */
  container: RefObject<HTMLElement | null>;
  /** The session after a change. */
  onChanged?: (session: Session) => void;
}

/** Does what the menu of a session offers. `dialogs` goes somewhere on the page. */
export function useSessionActions({ sessions, container, onChanged }: SessionActionsOptions) {
  const { slug } = useOrg();
  const router = useRouter();
  const { mutateAsync: pin } = usePinSession(slug);
  const { mutateAsync: update, isPending, variables } = useUpdateSession(slug);
  const { mutateAsync: stop } = useStopTurn(slug);
  const { mutateAsync: wake } = useWakeMachine(slug);
  const { mutateAsync: pause } = usePauseMachine(slug);
  const markSeen = useMarkSessionSeen(slug);
  const [dialog, setDialog] = useState<{ action: DialogAction; session: ActionSession } | null>(null);

  const commands = useMemo(() => {
    const apply = async (session: Session, change: Change) => {
      const places = placesFor(container, session.id, false);
      try {
        await change.send();
      } catch (error) {
        toast({
          variant: 'destructive',
          title: change.failed,
          description: errorMessage(error),
          action: {
            label: 'Try again',
            hint: 'Open the menu of the session again',
            onSelect: () => {
              void apply(session, change);
            },
          },
        });
        return;
      }
      const { undo } = change;
      toast({
        variant: 'success',
        title: change.done,
        description: session.title,
        ...(undo && {
          action: {
            label: 'Undo',
            hint: 'Open the menu of the session to change it back',
            onSelect: () => {
              void apply(session, undo);
            },
          },
        }),
      });
      // The row had the focus, and is somewhere else now or gone.
      if (container.current && document.activeElement === document.body) focus(container, places);
    };
    const save = async (sessionId: string, change: UpdateSession) => {
      const changed = await update({ sessionId, change });
      onChanged?.(changed);
    };

    const pinning = ({ id }: Session, pinned: boolean): Change => ({
      send: () => pin({ sessionId: id, pinned }),
      done: pinned ? 'Session pinned' : 'Session unpinned',
      failed: pinned ? 'The session was not pinned' : 'The session is still pinned',
    });
    const renaming = ({ id }: Session, title: string): Change => ({
      send: () => save(id, { title }),
      done: 'Session renamed',
      failed: 'The session was not renamed',
    });
    const archiving = ({ id }: Session, archived: boolean): Change => ({
      send: () => save(id, { status: archived ? 'archived' : 'open' }),
      done: archived ? 'Session archived' : 'Session reopened',
      failed: archived ? 'The session was not archived' : 'The session was not reopened',
    });
    return {
      pin: (session: Session, pinned: boolean) =>
        apply(session, { ...pinning(session, pinned), undo: pinning(session, !pinned) }),
      rename: (session: Session, title: string) =>
        apply(session, { ...renaming(session, title), undo: renaming(session, session.title) }),
      archive: (session: Session, archived: boolean) =>
        apply(session, { ...archiving(session, archived), undo: archiving(session, !archived) }),
      stop: async (session: Session) => {
        try {
          const wasBusy = await stop(session.id);
          toast({
            title: wasBusy ? 'The agent was asked to stop' : 'The agent was done already',
            description: session.title,
          });
        } catch (error) {
          toast({
            variant: 'destructive',
            title: 'The agent was not stopped',
            description: errorMessage(error),
          });
        }
      },
      turnOn: async (session: Session, startNew: boolean) => {
        try {
          // Not inside `onChanged?.(…)`, which would leave it out where nobody listens.
          const changed = await wake({ sessionId: session.id, startNew });
          onChanged?.(changed);
          toast({
            title: startNew ? 'The machine is starting' : 'The machine is waking up',
            description: session.title,
          });
        } catch (error) {
          toast({
            variant: 'destructive',
            title: startNew ? 'The machine was not started' : 'The machine was not woken',
            description: errorMessage(error),
          });
        }
      },
      pause: async (session: Session) => {
        try {
          const changed = await pause(session.id);
          onChanged?.(changed);
          toast({ title: 'The machine is pausing', description: session.title });
        } catch (error) {
          toast({
            variant: 'destructive',
            title: 'The machine was not paused',
            description: errorMessage(error),
          });
        }
      },
      copyLink: async ({ id }: Session) => {
        const { href } = router.buildLocation({
          to: '/o/$orgSlug/sessions/$sessionId',
          params: { orgSlug: slug, sessionId: id },
        });
        const link = new URL(href, window.location.origin).href;
        try {
          await navigator.clipboard.writeText(link);
          toast({ variant: 'success', title: 'Link copied' });
        } catch {
          // The browser can refuse, and has no clipboard on a page without HTTPS.
          toast({ variant: 'destructive', title: 'The link was not copied', description: link });
        }
      },
    };
  }, [slug, router, pin, update, stop, wake, pause, onChanged, container]);

  const act = useCallback(
    (action: SessionAction, session: ActionSession) => {
      switch (action) {
        case 'pin':
        case 'unpin':
          void commands.pin(session, action === 'pin');
          break;
        case 'reopen':
          void commands.archive(session, false);
          break;
        case 'mark_read':
          markSeen(session.id);
          break;
        case 'stop':
          void commands.stop(session);
          break;
        case 'wake':
          void commands.turnOn(session, false);
          break;
        case 'pause':
          void commands.pause(session);
          break;
        case 'start_machine':
          // Without a machine before there are no files that went with it.
          if (session.machine === null) void commands.turnOn(session, true);
          else setDialog({ action, session });
          break;
        case 'copy_link':
          void commands.copyLink(session);
          break;
        case 'rename':
        case 'move':
        case 'archive':
        case 'end':
        case 'delete':
        case 'clear':
          setDialog({ action, session });
          break;
        case 'open':
        case 'open_tab':
          // These are links.
          break;
      }
    },
    [commands, markSeen],
  );

  const focusRow = useCallback(
    (sessionId: string) => {
      focus(container, [sessionId]);
    },
    [container],
  );
  return {
    act,
    rename: commands.rename,
    /** What a session is called as soon as the person has said so. */
    newTitle: isPending ? variables.change.title : undefined,
    focusRow,
    dialogs: dialog && (
      <SessionDialog
        action={dialog.action}
        session={sessions.find(({ id }) => id === dialog.session.id) ?? dialog.session}
        container={container}
        onClose={() => {
          setDialog(null);
        }}
        onRename={commands.rename}
        onArchive={commands.archive}
        onStart={(session) => commands.turnOn(session, true)}
        onChanged={onChanged}
      />
    ),
  };
}

interface SessionDialogProps extends Pick<SessionActionsOptions, 'container'> {
  action: DialogAction;
  session: ActionSession;
  onClose: () => void;
  onRename: (session: Session, title: string) => Promise<void>;
  onArchive: (session: Session, archived: boolean) => Promise<void>;
  onStart: (session: Session) => Promise<void>;
  onChanged: ((session: Session) => void) | undefined;
}

function SessionDialog(props: SessionDialogProps) {
  const { action, session, container, onClose, onRename, onArchive, onStart, onChanged } = props;
  const { slug } = useOrg();
  const { sessionId: openId } = useParams({ strict: false });
  const navigate = useNavigate();
  /** What may get the focus afterwards, the best one first. */
  const places = useRef<Place[]>([]);
  const close = (leaves = false) => {
    places.current = placesFor(container, session.id, leaves);
    onClose();
  };
  const common = {
    session,
    onClose: () => {
      close();
    },
    onFocusBack: () => {
      focus(container, places.current);
    },
  };
  switch (action) {
    case 'rename':
      return (
        <RenameSessionDialog
          {...common}
          onSave={(title) => {
            void onRename(session, title);
          }}
        />
      );
    case 'archive':
      return (
        <ArchiveSessionDialog
          {...common}
          onArchive={() => {
            close(true);
            void onArchive(session, true);
          }}
        />
      );
    case 'end':
      return (
        <EndSessionDialog
          {...common}
          org={slug}
          onEnded={(ended) => {
            onChanged?.(ended);
            close(session.status === 'open');
            toast({ variant: 'success', title: 'Session ended', description: ended.title });
          }}
        />
      );
    case 'delete':
      return (
        <DeleteSessionDialog
          {...common}
          org={slug}
          onDeleted={() => {
            close(true);
            toast({ variant: 'success', title: 'Session deleted', description: session.title });
            // Nothing is left to show on its page.
            if (openId === session.id)
              void navigate({ to: '/o/$orgSlug/sessions', params: { orgSlug: slug } });
          }}
        />
      );
    case 'clear':
      return <ClearConversationDialog {...common} org={slug} busy={isBusy(session)} />;
    case 'start_machine':
      return (
        <StartMachineDialog
          onClose={common.onClose}
          onFocusBack={common.onFocusBack}
          onStart={() => {
            void onStart(session);
          }}
        />
      );
    case 'move':
      return (
        <MoveDialog
          org={slug}
          session={session}
          obstacle={moveObstacle(session)}
          onClose={onClose}
          onMoved={(moved) => {
            onChanged?.(moved);
            toast({ variant: 'success', title: 'Session moved', description: moved.title });
          }}
        />
      );
  }
}

/** The ID of a session whose row gets the focus. */
type Place = string | undefined;
type Container = SessionActionsOptions['container'];

const rowsIn = ({ current }: Container) => [
  ...(current?.querySelectorAll<HTMLElement>('[data-session-row]') ?? []),
];

/** With a session that leaves the list, the one after it goes before it. */
function placesFor(container: Container, sessionId: string, leaves: boolean): Place[] {
  const rows = rowsIn(container).map(({ dataset }) => dataset['sessionRow']);
  const at = rows.indexOf(sessionId);
  const next = at < 0 ? undefined : (rows[at + 1] ?? rows[at - 1]);
  return leaves ? [next, sessionId] : [sessionId, next];
}

function focus(container: Container, places: readonly Place[]) {
  const rows = rowsIn(container);
  const row = places
    .map((place) => rows.find(({ dataset }) => place !== undefined && dataset['sessionRow'] === place))
    .find((row) => row !== undefined);
  (row ?? document.getElementById('content'))?.focus({ preventScroll: true });
}
