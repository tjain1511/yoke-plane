import { type Session, type SessionState, UpdateSession } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import {
  Alert,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Input,
  NavigationButton,
  SessionStatusBadge,
  toast,
} from '@yoke/ui';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRightLeft,
  Ellipsis,
  PanelRight,
  Pencil,
  Power,
} from 'lucide-react';
import { type RefObject, type SubmitEvent, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useEndSession, useUpdateSession } from '../../api/queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { useNow } from '../../lib/use-now.ts';
import { statusOf } from '../sessions/session-status.ts';
import { endOfMachine, isWorkAtRisk } from '../sessions/work-at-risk.tsx';
import { WorkspaceButton } from '../workspace/workspace-button.tsx';
import { EditorButton } from '../connect/editor-button.tsx';
import { DesktopButton } from '../desktop/desktop-button.tsx';
import { TerminalButton } from '../terminal/terminal-button.tsx';
import { MoveDialog } from './move-dialog.tsx';

const TITLE_LIMIT = UpdateSession.shape.title.unwrap().maxLength ?? undefined;

export interface SessionHeaderProps {
  org: string;
  session: Session;
  /** What it does. Null: not known yet. */
  state: SessionState | null;
  /** Why its last turn failed, if it did. */
  turnFailure: string | null;
  access: SessionAccess;
  /** Whether a turn is queued, running or waiting for an approval. The machine is not idle then. */
  isBusy: boolean;
  terminalOpen: boolean;
  onTerminalOpenChange: (open: boolean) => void;
  workspaceId: string;
  workspaceOpen: boolean;
  onWorkspaceOpenChange: (open: boolean) => void;
  workspaceToggle: RefObject<HTMLButtonElement | null>;
  desktopOpen: boolean;
  onDesktopOpenChange: (open: boolean) => void;
  detailsId: string;
  detailsOpen: boolean;
  onDetailsOpenChange: (open: boolean) => void;
  detailsToggle: RefObject<HTMLButtonElement | null>;
  /** The session after a change made here. */
  onChanged: (session: Session) => void;
}

export function SessionHeader(props: SessionHeaderProps) {
  const { org, session, state, turnFailure, access, isBusy, terminalOpen, onTerminalOpenChange, onChanged } =
    props;
  const { desktopOpen, onDesktopOpenChange } = props;
  const { detailsId, detailsOpen, onDetailsOpenChange, detailsToggle } = props;
  const { workspaceId, workspaceOpen, onWorkspaceOpenChange, workspaceToggle } = props;
  const { machine, status } = session;
  const update = useUpdateSession(org);
  const [renaming, setRenaming] = useState(false);
  const [ending, setEnding] = useState(false);
  const [moving, setMoving] = useState(false);
  const canWrite = access === 'write';
  const canEnd = machine !== null && !['destroying', 'destroyed', 'failed'].includes(machine.status);
  const archived = status === 'archived';
  const cannotMove = archived
    ? 'Reopen the session first.'
    : isBusy
      ? 'Wait until the agent is done, or stop it.'
      : null;

  /** The new one is there before the server has answered. */
  const title = (update.isPending ? update.variables.change.title : undefined) ?? session.title;

  const save = (change: UpdateSession) => {
    update.mutate(
      { sessionId: session.id, change },
      {
        onSuccess: (changed) => {
          onChanged(changed);
        },
        onError: (error) => {
          toast({
            variant: 'destructive',
            title: 'The session was not changed',
            description: errorMessage(error),
          });
        },
      },
    );
  };

  return (
    // On a phone it is the only bar, in place of the one with the name of the organization. Below a desktop
    // the title needs the room, so what the sidebar or the menu has too is left out.
    <header className="shrink-0 border-b border-border px-gutter py-2.5 max-md:px-1 max-md:pt-[calc(--spacing(2)+env(safe-area-inset-top))] max-md:pb-2">
      <div className="flex min-h-8 min-w-0 items-center gap-2 max-md:min-h-11 max-md:gap-0">
        <NavigationButton />
        <Button asChild variant="ghost" size="icon" className="-ml-2 size-8 max-lg:hidden">
          <Link to="/o/$orgSlug/sessions" params={{ orgSlug: org }} aria-label="Back to sessions">
            <ArrowLeft aria-hidden />
          </Link>
        </Button>
        {renaming ? (
          <TitleForm
            title={title}
            onCancel={() => {
              setRenaming(false);
            }}
            onSave={(title) => {
              setRenaming(false);
              save({ title });
            }}
          />
        ) : (
          <>
            {/* The state is below the title, and on a desktop before the buttons. */}
            <div className="min-w-0 max-lg:grid max-md:px-1 lg:contents">
              <h1 className="truncate text-base font-semibold tracking-tight max-md:text-sm" title={title}>
                {title}
              </h1>
              <SessionStatusBadge
                status={statusOf(session, state, turnFailure)}
                className="lg:order-1 lg:ml-auto max-lg:border-0 max-lg:bg-transparent max-lg:p-0"
              />
            </div>
            {canWrite && (
              <IconButton
                label="Rename"
                className="size-7 shrink-0 text-muted-foreground max-lg:hidden"
                onClick={() => {
                  setRenaming(true);
                }}
              >
                <Pencil aria-hidden />
              </IconButton>
            )}
            <div className="flex shrink-0 items-center gap-1 max-lg:ml-auto max-md:gap-0 lg:order-2">
              <TerminalButton
                org={org}
                session={session}
                open={terminalOpen}
                onOpenChange={onTerminalOpenChange}
              />
              <WorkspaceButton
                ref={workspaceToggle}
                panelId={workspaceId}
                open={workspaceOpen}
                onOpenChange={onWorkspaceOpenChange}
              />
              <EditorButton />
              <DesktopButton
                org={org}
                session={session}
                open={desktopOpen}
                onOpenChange={onDesktopOpenChange}
              />
              <IconButton
                ref={detailsToggle}
                label="Session details"
                variant={detailsOpen ? 'secondary' : 'ghost'}
                className="size-8"
                aria-expanded={detailsOpen}
                aria-controls={detailsOpen ? detailsId : undefined}
                onClick={() => {
                  onDetailsOpenChange(!detailsOpen);
                }}
              >
                <PanelRight aria-hidden />
              </IconButton>
              {canWrite && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton label="Session actions" className="size-8">
                      <Ellipsis aria-hidden />
                    </IconButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {/* Wider screens have a button beside the title. */}
                    <DropdownMenuItem
                      className="lg:hidden"
                      onSelect={() => {
                        setRenaming(true);
                      }}
                    >
                      <Pencil aria-hidden />
                      Rename
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => {
                        save({ status: archived ? 'open' : 'archived' });
                      }}
                    >
                      {archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
                      {archived ? 'Reopen' : 'Archive'}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={cannotMove !== null}
                      onSelect={() => {
                        setMoving(true);
                      }}
                    >
                      <ArrowRightLeft aria-hidden />
                      <span className="grid">
                        Move to another provider…
                        {cannotMove !== null && <span className="text-xs">{cannotMove}</span>}
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      destructive
                      disabled={!canEnd}
                      onSelect={() => {
                        setEnding(true);
                      }}
                    >
                      <Power aria-hidden />
                      End session
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </>
        )}
      </div>
      <EndSessionDialog
        org={org}
        sessionId={session.id}
        open={ending}
        onOpenChange={setEnding}
        onEnded={onChanged}
      />
      {moving && (
        <MoveDialog
          org={org}
          session={session}
          obstacle={cannotMove}
          onClose={() => {
            setMoving(false);
          }}
          onMoved={onChanged}
        />
      )}
    </header>
  );
}

function TitleForm({
  title,
  onSave,
  onCancel,
}: {
  title: string;
  onSave: (title: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(title);
  const trimmed = value.trim();
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (trimmed === '' || trimmed === title) onCancel();
    else onSave(trimmed);
  };
  return (
    <form className="flex min-w-0 flex-1 items-center gap-2" onSubmit={submit}>
      <Input
        autoFocus
        aria-label="Title"
        value={value}
        maxLength={TITLE_LIMIT}
        className="h-8 max-w-md"
        onChange={(event) => {
          setValue(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel();
        }}
      />
      <Button type="submit" size="sm">
        Save
      </Button>
      <Button size="sm" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}

function EndSessionDialog({
  org,
  sessionId,
  open,
  onOpenChange,
  onEnded,
}: {
  org: string;
  sessionId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEnded: (session: Session) => void;
}) {
  const end = useEndSession(org, sessionId);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>End this session?</AlertDialogTitle>
          <AlertDialogDescription>
            The machine and its disk are destroyed, with everything on them that was not pushed or exported.
            The conversation is kept and archived. Reopen it to continue on a new machine.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {end.isError && (
          <Alert variant="destructive" title="The session was not ended">
            {errorMessage(end.error)}
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction
            loading={end.isPending}
            onClick={(event) => {
              event.preventDefault();
              end.mutate(undefined, {
                onSuccess: (ended) => {
                  onEnded(ended);
                  onOpenChange(false);
                },
              });
            }}
          >
            End session
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Shown while there is still time to save the work. */
export function LoseWorkWarning({ session }: { session: Session }) {
  const { machine } = session;
  const now = useNow();
  if (!isWorkAtRisk(machine, now)) return null;
  return (
    // The width of the conversation below.
    <div className="mx-auto w-full max-w-3xl shrink-0 px-gutter pt-3">
      <Alert variant="warning" className="py-3" title={endOfMachine(machine)}>
        Push or export your work before then. The conversation is kept.
      </Alert>
    </div>
  );
}
