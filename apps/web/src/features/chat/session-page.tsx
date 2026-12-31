import type { Activity, Session } from '@yoke/contracts';
import { Link, useParams } from '@tanstack/react-router';
import { Button, cn, EmptyState, ErrorState, TopBar } from '@yoke/ui';
import { MessageCircleQuestionMark } from 'lucide-react';
import { lazy, type ReactNode, Suspense, useEffect, useId, useRef, useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import { useSession, useSessionConnectors } from '../../api/queries.ts';
import { accessOf, sessionAccess } from '../../lib/access.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { useServices } from '../../services.tsx';
import { DesktopPanel } from '../desktop/desktop-panel.tsx';
import { useOrg } from '../shell/org-context.ts';
import { useFreshWorkspace } from '../../api/workspace-queries.ts';
import { MachineContext, type SshTarget } from '../connect/machine-context.ts';
import { SshDialog } from '../connect/ssh-dialog.tsx';
import { usePages } from '../ports/use-pages.ts';
import { useTerminals } from '../terminal/kept-terminals.ts';
import { TerminalPanel } from '../terminal/terminal-panel.tsx';
import { useTerminalAccess } from '../terminal/use-terminal-access.ts';
import { changeDirectory, mentionOf } from '../workspace/paths.ts';
import { usePlace } from '../workspace/use-place.ts';
import { WorkspaceLinks } from '../workspace/workspace-links.tsx';
import { WorkspaceSkeleton } from '../workspace/workspace-skeleton.tsx';
import { StopActivityContext } from './activity-stop.tsx';
import { ConversationSkeleton, HeaderSkeleton } from './chat-skeleton.tsx';
import { ChatThread } from './chat-thread.tsx';
import { useDetailsState } from './details-state.ts';
import { SessionDetails } from './session-details.tsx';
import { LoseWorkWarning, SessionHeader } from './session-header.tsx';
import { addToDraft, firstMessageOf, forgetFirstMessage } from './drafts.ts';
import { focusComposer } from './focus.ts';
import { activeTurn, lastFailure, startedTimeline, stateOf } from './timeline.ts';
import { useFreshLists, useSeen } from './use-session-marks.ts';
import { useSessionStream } from './use-session-stream.ts';

/** With all of its viewers, which a conversation does without. */
const WorkspacePanel = lazy(() => import('../workspace/workspace-panel.tsx'));

export function SessionPage() {
  const { slug } = useOrg();
  const { sessionId } = useParams({ from: '/o/$orgSlug/sessions/$sessionId' });
  const session = useSession(slug, sessionId);

  // Checked before the data, because access can end while the page is open.
  if (hasCode(session.error, 'not_found') || hasCode(session.error, 'forbidden')) return <SessionNotFound />;
  if (session.data) {
    return (
      <SessionView
        key={sessionId}
        initial={session.data}
        onStreamEnded={() => {
          void session.refetch();
        }}
      />
    );
  }
  if (!session.isError) {
    return (
      <>
        <HeaderSkeleton />
        <ConversationSkeleton label="Loading the session" />
      </>
    );
  }
  return (
    <WithoutSession>
      <ErrorState
        headingAs="h1"
        title="The session could not be loaded"
        message={errorMessage(session.error)}
        retrying={session.isFetching}
        onRetry={() => {
          void session.refetch();
        }}
      />
    </WithoutSession>
  );
}

/** Something in the middle, below the way to the other pages that a session has in its own header. */
function WithoutSession({ children }: { children: ReactNode }) {
  return (
    <>
      <TopBar narrowOnly />
      <div className="flex flex-1 items-center justify-center p-gutter">{children}</div>
    </>
  );
}

function SessionView({ initial, onStreamEnded }: { initial: Session; onStreamEnded: () => void }) {
  const { slug, me, organization } = useOrg();
  const { api } = useServices();
  const { timeline, dispatch, connection, reconnect } = useSessionStream(slug, initial.id, {
    onEnded: onStreamEnded,
  });
  useSeen(slug, initial.id, timeline);
  useFreshLists(slug, timeline);
  const session = timeline.session ?? initial;
  const access = sessionAccess(organization.role, me.user.id, session);
  // The conversation names them. Asked for while it loads, so that the names do not change on the screen.
  useSessionConnectors(slug, initial.id);
  const terminals = useTerminals(initial.id);
  const terminalOpen = terminals.open;
  const [desktopOpen, setDesktopOpen] = useState(false);
  const addImages = useRef<((files: readonly File[]) => void) | null>(null);
  const [terminalStart, setTerminalStart] = useState<{ text: string } | null>(null);
  const { place, wide, go, setWide } = usePlace();
  const workspaceId = useId();
  const workspaceToggle = useRef<HTMLButtonElement>(null);
  const details = useDetailsState(me.user.id, { taken: place !== null });
  const mayReach = accessOf(organization.role).openAccess;
  // Here and not in the details, so that a port that ended while they were hidden is still reported.
  const ports = usePages(slug, session, {
    enabled: mayReach,
    watched: details.open || place?.view === 'outputs',
    portsSeq: timeline.portsSeq,
  });
  const [sshTarget, setSshTarget] = useState<SshTarget | null>(null);
  const detailsId = useId();
  const detailsToggle = useRef<HTMLButtonElement>(null);
  useDocumentTitle(session.title);

  const [firstMessage] = useState(() => firstMessageOf(initial.id));
  const loaded = timeline.session !== null;
  useEffect(() => {
    if (loaded) forgetFirstMessage(initial.id);
  }, [loaded, initial.id]);
  // The same thread before and after its events arrive, so that nothing moves and the focus stays.
  const starting = !loaded && firstMessage !== undefined && connection !== 'closed';
  const shown = starting ? startedTimeline(initial, firstMessage) : timeline;
  const isBusy = activeTurn(shown) !== null;
  const state = shown.session && stateOf(shown, session.status);

  const { machine } = session;
  useFreshWorkspace(
    slug,
    session.id,
    [timeline.repositorySeq, timeline.artifactSeq, isBusy, machine?.generation, machine?.status].join(' '),
  );
  const terminal = useTerminalAccess(slug, session);
  const canWrite = access === 'write' && session.status === 'open';
  /** Back to where the conversation is, which the workspace can cover. */
  const toConversation = () => {
    if (wide) setWide(false);
  };

  const stopActivity =
    access === 'write' && session.status !== 'archived'
      ? (activity: Activity) => api.stopActivity(slug, session.id, activity).then(() => undefined)
      : null;

  return (
    <MachineContext value={mayReach ? { ports, connect: setSshTarget } : null}>
      <StopActivityContext value={stopActivity}>
        <WorkspaceLinks org={slug} sessionId={session.id} go={go}>
          <SessionHeader
            org={slug}
            session={session}
            state={state}
            turnFailure={lastFailure(shown)}
            access={access}
            isBusy={isBusy}
            terminalOpen={terminalOpen}
            onTerminalOpenChange={(open) => {
              terminals.show(open);
              // There is room for one of them.
              if (open) setDesktopOpen(false);
            }}
            desktopOpen={desktopOpen}
            onDesktopOpenChange={(open) => {
              setDesktopOpen(open);
              if (!open) return;
              terminals.show(false);
              // It is beside the conversation, which the whole page of the workspace would hide.
              toConversation();
            }}
            workspaceId={workspaceId}
            workspaceOpen={place !== null}
            onWorkspaceOpenChange={(open) => {
              go(open ? { view: 'files' } : null);
            }}
            workspaceToggle={workspaceToggle}
            detailsId={detailsId}
            detailsOpen={details.open}
            onDetailsOpenChange={details.setOpen}
            detailsToggle={detailsToggle}
            onChanged={(changed) => {
              dispatch({ type: 'session', session: changed });
            }}
          />
          <div className="flex min-h-0 flex-1">
            <div className={cn('relative flex min-w-0 flex-1 flex-col', wide && place && 'lg:hidden')}>
              {/* On a phone the terminal or the desktop covers it, so nothing in it may be reached. It keeps its place. */}
              <div className={cn('contents', (terminalOpen || desktopOpen) && 'max-md:invisible')}>
                <LoseWorkWarning session={session} />
                {shown.session === null ? (
                  connection === 'closed' ? (
                    <div className="flex flex-1 items-center justify-center p-gutter">
                      <ErrorState
                        headingAs="h2"
                        title="The conversation could not be loaded"
                        message="The live connection was refused."
                        onRetry={reconnect}
                      />
                    </div>
                  ) : (
                    <ConversationSkeleton label="Loading the conversation" />
                  )
                ) : (
                  <ChatThread
                    org={slug}
                    session={session}
                    access={access}
                    timeline={shown}
                    starting={starting}
                    dispatch={dispatch}
                    connection={connection}
                    onReconnect={reconnect}
                    addImages={addImages}
                  />
                )}
              </div>
              {terminalOpen && (
                <TerminalPanel
                  org={slug}
                  session={session}
                  terminals={terminals}
                  start={terminalStart}
                  onStarted={() => {
                    setTerminalStart(null);
                  }}
                />
              )}
              {desktopOpen && (
                <DesktopPanel
                  org={slug}
                  session={session}
                  onClose={() => {
                    setDesktopOpen(false);
                  }}
                  onPicture={
                    access === 'write' && session.status !== 'archived'
                      ? (picture) => addImages.current?.([picture])
                      : null
                  }
                />
              )}
            </div>
            {place && (
              <Suspense fallback={<WorkspaceSkeleton />}>
                <WorkspacePanel
                  {...{ org: slug, session, access, place, wide, go }}
                  id={workspaceId}
                  onWideChange={setWide}
                  toggle={workspaceToggle}
                  mention={
                    canWrite
                      ? (path) => {
                          toConversation();
                          addToDraft(session.id, mentionOf(path));
                          // Once the conversation is there to be focused.
                          requestAnimationFrame(focusComposer);
                        }
                      : null
                  }
                  openTerminal={
                    terminal?.available
                      ? (directory) => {
                          toConversation();
                          const text = changeDirectory(directory);
                          setTerminalStart(text === null ? null : { text });
                          setDesktopOpen(false);
                          terminals.show(true);
                        }
                      : null
                  }
                />
              </Suspense>
            )}
            <SessionDetails
              id={detailsId}
              org={slug}
              session={session}
              sessionState={state}
              access={access}
              isBusy={isBusy}
              repositorySeq={timeline.repositorySeq}
              timeline={shown}
              state={details}
              toggle={detailsToggle}
            />
          </div>
          {sshTarget && (
            <SshDialog
              org={slug}
              sessionId={session.id}
              target={sshTarget}
              onClose={() => {
                setSshTarget(null);
              }}
            />
          )}
        </WorkspaceLinks>
      </StopActivityContext>
    </MachineContext>
  );
}

function SessionNotFound() {
  const { slug } = useOrg();
  useDocumentTitle('Session not found');
  return (
    <WithoutSession>
      <EmptyState
        headingAs="h1"
        icon={MessageCircleQuestionMark}
        title="Session not found"
        description="It may have been deleted, or it belongs to someone else."
        action={
          <Button asChild variant="outline">
            <Link to="/o/$orgSlug/sessions" params={{ orgSlug: slug }}>
              Go to sessions
            </Link>
          </Button>
        }
      />
    </WithoutSession>
  );
}
