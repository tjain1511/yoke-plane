import { type Session, type SessionState, UpdateSession } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Alert, Button, IconButton, Input, NavigationButton, SessionStatusBadge } from '@yoke/ui';
import { ArrowLeft, PanelRight, Pencil } from 'lucide-react';
import { type RefObject, type SubmitEvent, useRef, useState } from 'react';
import { useIsPinned } from '../../api/queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { useNow } from '../../lib/use-now.ts';
import type { ActionSession } from '../sessions/session-actions.ts';
import { SessionMenuButton } from '../sessions/session-menu.tsx';
import { statusOf } from '../sessions/session-status.ts';
import { useSessionActions } from '../sessions/use-session-actions.tsx';
import { endOfMachine, isWorkAtRisk } from '../sessions/work-at-risk.tsx';
import { WorkspaceButton } from '../workspace/workspace-button.tsx';
import { EditorButton } from '../connect/editor-button.tsx';
import { DesktopButton } from '../desktop/desktop-button.tsx';
import { useOrg } from '../shell/org-context.ts';
import { TerminalButton } from '../terminal/terminal-button.tsx';

const TITLE_LIMIT = UpdateSession.shape.title.unwrap().maxLength ?? undefined;

export interface SessionHeaderProps {
  org: string;
  session: Session;
  /** What it does. Null: not known yet. */
  state: SessionState | null;
  /** Why its last turn failed, if it did. */
  turnFailure: string | null;
  access: SessionAccess;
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
  const { org, session, state, turnFailure, access, terminalOpen, onTerminalOpenChange, onChanged } = props;
  const { desktopOpen, onDesktopOpenChange } = props;
  const { detailsId, detailsOpen, onDetailsOpenChange, detailsToggle } = props;
  const { workspaceId, workspaceOpen, onWorkspaceOpenChange, workspaceToggle } = props;
  const { me } = useOrg();
  const bar = useRef<HTMLElement>(null);
  const pinned = useIsPinned(org, session, session.ownerUserId === me.user.id) ?? null;
  const listed: ActionSession = { ...session, pinned, unread: false, state };
  const actions = useSessionActions({ sessions: [listed], container: bar, onChanged });
  const [renaming, setRenaming] = useState(false);
  const canWrite = access === 'write';
  /** The new one is there before the server has answered. */
  const title = actions.newTitle ?? session.title;

  return (
    // On a phone it is the only bar, in place of the one with the name of the organization. Below a desktop
    // the title needs the room, so what the sidebar or the menu has too is left out.
    <header
      ref={bar}
      className="shrink-0 border-b border-border px-gutter py-2.5 max-md:px-2 max-md:pt-[calc(--spacing(2)+env(safe-area-inset-top))] max-md:pb-2"
    >
      <div className="flex min-h-8 min-w-0 items-center gap-2 max-md:min-h-10 max-md:gap-1">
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
              void actions.rename(session, title);
            }}
          />
        ) : (
          <>
            {/* The state is below the title, and on a desktop before the buttons. */}
            <div className="min-w-0 max-lg:grid max-md:px-1 lg:contents">
              <h1 className="truncate text-base font-semibold max-md:text-sm" title={title}>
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
              <SessionMenuButton
                session={listed}
                isOpen
                row={session.id}
                onAction={(action) => {
                  // Here the title itself can be changed.
                  if (action === 'rename') setRenaming(true);
                  else actions.act(action, listed);
                }}
              />
            </div>
          </>
        )}
      </div>
      {actions.dialogs}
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
