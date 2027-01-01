import { AssistantRuntimeProvider, ThreadPrimitive, useThreadViewport } from '@assistant-ui/react';
import type { MachineView, Session, TurnChange } from '@yoke/contracts';
import { Alert, Button, cn, EmptyState, ScrollEdge, toast, useArrivals } from '@yoke/ui';
import { ArrowDown, ShieldQuestion } from 'lucide-react';
import { type Dispatch, type RefObject, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { AddRepositoryButton } from '../git/repository-list.tsx';
import { errorMessage } from '../../api/api-error.ts';
import { useSessionPlugins } from '../../api/plugins-queries.ts';
import { useHarnessModels } from '../../api/queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { useOnline } from '../../lib/use-online.ts';
import { useServices } from '../../services.tsx';
import { previewOf } from '../attachments/image-drafts.ts';
import { useComposerImages } from '../attachments/use-composer-images.ts';
import { modesOf } from '../models/modes.ts';
import { ModelMenu, ModeMenu } from '../models/turn-choices.tsx';
import { LimitIndicator } from '../usage/account-limits.tsx';
import { useConnectorNames } from '../connectors/use-connector-names.ts';
import { agentState, nextMessageNote } from './activities.ts';
import { ActivityIndicator } from './activity-list.tsx';
import { ChatContext, type ChatContextValue } from './chat-context.ts';
import { ClearConversationDialog } from './clear-dialog.tsx';
import { Composer } from './composer.tsx';
import { CLEAR, commandsOf } from './directives.ts';
import type { Outgoing } from './drafts.ts';
import { approvalCardId, focusComposer } from './focus.ts';
import { keepPlace } from './keep-place.ts';
import { AssistantMessage, NoticeMessage, UserMessage } from './messages.tsx';
import { useChatRuntime } from './runtime.ts';
import {
  activeTurn,
  lastCleared,
  lastUserMessage,
  pendingApprovals,
  type Timeline,
  type TimelineAction,
  type TimelineItem,
} from './timeline.ts';
import { TurnStatusLine } from './turn-status.tsx';
import type { ConnectionState } from './use-session-stream.ts';

/** Asks for events from before the first one shown. */
function useEarlierEvents(
  org: string,
  sessionId: string,
  timeline: Timeline,
  dispatch: Dispatch<TimelineAction>,
) {
  const { api } = useServices();
  const [loading, setLoading] = useState(false);
  const before = timeline.events[0]?.seq;

  const load = async (viewport: HTMLElement | null) => {
    if (before === undefined || loading) return;
    setLoading(true);
    try {
      const { items, nextCursor } = await api.timeline(org, sessionId, before);
      if (viewport) keepPlace(viewport);
      dispatch({ type: 'earlier', before, events: items, hasMore: nextCursor !== null });
      // The button may be gone now.
      viewport?.focus({ preventScroll: true });
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Earlier messages could not be loaded',
        description: errorMessage(error),
      });
    }
    setLoading(false);
  };
  return { loading, load };
}

const MESSAGES = { user: UserMessage, assistant: AssistantMessage, system: NoticeMessage };

const NO_ACCESS: Record<Exclude<SessionAccess, 'write'>, string> = {
  viewer: 'You can read this conversation. Viewers cannot send messages.',
  not_owner: 'You can read this conversation. Only its owner can send messages.',
};

function disabledReason(access: SessionAccess, session: Session): string | null {
  if (access !== 'write') return NO_ACCESS[access];
  return session.status === 'archived' ? 'This session is archived. Reopen it to continue.' : null;
}

/** The failed turn that nothing followed. Older failures are history. */
function retryableTurnId({ items }: Timeline): string | null {
  const last = items.findLast((item) => item.kind !== 'notice' || item.notice.type !== 'machine');
  return last?.kind === 'notice' && last.notice.type === 'turn_failed' ? last.notice.turnId : null;
}

/** Of the newest line about a machine. */
function latestMachine({ items }: Timeline): MachineView | null {
  const last = items.findLast((item) => item.kind === 'notice' && item.notice.type === 'machine');
  return last?.kind === 'notice' && last.notice.type === 'machine' ? last.notice.machine : null;
}

/** The newest finished answer, to be read out once instead of piece by piece. */
function latestAnswer({ items }: Timeline): string {
  const texts = items.flatMap((item) =>
    item.kind === 'assistant'
      ? item.parts.flatMap((part) => (part.type === 'text' && !part.streaming ? part.text : []))
      : [],
  );
  return texts.at(-1) ?? '';
}

/** Another one each time that something is added at the end, also to an answer that is being written. */
function endOf({ items }: Timeline): string {
  const last = items.at(-1);
  if (last?.kind !== 'assistant') return last?.key ?? '';
  const part = last.parts.at(-1);
  return `${last.key} ${String(last.parts.length)} ${part?.type === 'text' ? String(part.text.length) : ''}`;
}

/** Finds the turn of the last thing the agent said in it, so that its model is shown once. */
function useShownTurns({ items, turns }: Timeline) {
  return useMemo(() => {
    const last = new Map<string | null, string>();
    for (const item of items) if (item.kind === 'assistant') last.set(item.turnId, item.key);
    const byId = new Map(turns.map((turn) => [turn.id, turn]));
    return (item: TimelineItem) =>
      item.kind === 'assistant' && item.turnId !== null && last.get(item.turnId) === item.key
        ? byId.get(item.turnId)
        : undefined;
  }, [items, turns]);
}

export interface ChatThreadProps {
  org: string;
  session: Session;
  access: SessionAccess;
  timeline: Timeline;
  dispatch: Dispatch<TimelineAction>;
  connection: ConnectionState;
  onReconnect: () => void;
  /** The timeline is only what the person just sent; the session's own is on its way. */
  starting?: boolean;
  /** Takes pictures from elsewhere on the page into the composer. */
  addImages?: RefObject<((files: readonly File[]) => void) | null>;
}

export function ChatThread({
  org,
  session,
  access,
  timeline,
  dispatch,
  connection,
  onReconnect,
  starting = false,
  addImages,
}: ChatThreadProps) {
  const { api, imageUrl } = useServices();
  const [stoppingTurnId, setStoppingTurnId] = useState<string | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const arrivals = useArrivals(!starting);
  const earlier = useEarlierEvents(org, session.id, timeline, dispatch);
  const turn = activeTurn(timeline);
  const blocked = disabledReason(access, session);
  const sendNote = nextMessageNote(timeline);
  /** The agent has nothing left to do itself, so a message can follow. */
  const isFree = turn === null || sendNote !== null;
  const models = useHarnessModels(org, session.projectId).data?.items.find(
    ({ harness }) => harness === session.harness,
  );
  const modes = models && modesOf(models, session);
  const plugins = useSessionPlugins(org, session.id).data?.items;
  const commands = useMemo(() => [CLEAR, ...commandsOf(plugins ?? [])], [plugins]);
  const { model = null, reasoningEffort = null, permissionMode = null } = session;
  const shownTurn = useShownTurns(timeline);
  const [choosing, setChoosing] = useState(false);
  const [clearing, setClearing] = useState(false);
  /** The last clear whose history the person wants to see. */
  const [unfolded, setUnfolded] = useState<string | null>(null);
  const clearedAt = lastCleared(timeline);
  const divider = clearedAt < 0 ? undefined : timeline.items[clearedAt];
  const isFolded = divider !== undefined && divider.key !== unfolded;
  const note = turn ? 'Applies from the next message on. The running turn stays as it is.' : undefined;
  const { names: connectors, ids: connectorIds } = useConnectorNames(org, session.id);

  const images = useComposerImages({
    ...{ draftKey: session.id, org, projectId: session.projectId, view: models, model },
    enabled: blocked === null,
  });
  useImperativeHandle(addImages, () => images.add);

  const post = (key: string, { body, attachments }: Outgoing) => {
    const attachmentIds = attachments.map(({ id }) => id);
    const input = { body, ...(attachmentIds.length > 0 && { attachmentIds }) };
    api.postMessage(org, session.id, input, key).then(
      ({ messageId, turnId }) => {
        dispatch({ type: 'accepted', key, messageId, turnId });
      },
      (error: unknown) => {
        dispatch({ type: 'send_failed', key, error: errorMessage(error) });
      },
    );
  };
  const send = (message: Outgoing) => {
    const key = crypto.randomUUID();
    dispatch({ type: 'send', key, message });
    post(key, message);
  };
  const choose = (change: TurnChange) => {
    setChoosing(true);
    api
      .updateSession(org, session.id, change)
      .then(
        (changed) => {
          dispatch({ type: 'session', session: changed });
        },
        (error: unknown) => {
          toast({ variant: 'destructive', title: 'Nothing was changed', description: errorMessage(error) });
        },
      )
      .finally(() => {
        setChoosing(false);
      });
  };
  const stop = (turnId: string) => {
    setStoppingTurnId(turnId);
    focusComposer();
    api.interruptTurn(org, session.id, turnId).catch((error: unknown) => {
      setStoppingTurnId(null);
      toast({ variant: 'destructive', title: 'The turn was not stopped', description: errorMessage(error) });
    });
  };

  const chat: ChatContextValue = {
    session,
    access,
    connectors,
    connectorIds,
    models,
    modes,
    shownTurn,
    imageUrl: (id) => previewOf(id) ?? imageUrl(org, session.id, id),
    canSend: blocked === null && isFree,
    answerApproval: async (approvalId, decision) => {
      await api.answerApproval(org, session.id, approvalId, { decision });
    },
    resend: (key) => {
      const item = timeline.items.find((item) => item.key === key);
      if (item?.kind !== 'user' || item.delivery !== 'failed') return;
      dispatch({ type: 'resend', key });
      post(key, item);
      focusComposer();
    },
    discard: (key) => {
      const item = timeline.items.find((item) => item.key === key);
      // The server refuses to delete those of a message that did reach it.
      if (item?.kind === 'user') images.discard(item.attachments);
      dispatch({ type: 'discard', key });
      focusComposer();
    },
    repeatLastMessage: () => {
      const last = lastUserMessage(timeline);
      if (last) send({ body: last.body, attachments: last.attachments });
      focusComposer();
    },
    retryableTurnId: retryableTurnId(timeline),
    latestMachine: latestMachine(timeline),
  };

  const runtime = useChatRuntime({
    items: isFolded ? timeline.items.slice(clearedAt) : timeline.items,
    isRunning: !isFree,
    isDisabled: blocked !== null,
    onSend: (body) => {
      send({ body, attachments: images.take() });
    },
  });

  return (
    <ChatContext value={chat}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root {...arrivals} className="flex min-h-0 flex-1 flex-col">
          <ThreadPrimitive.Viewport
            ref={viewport}
            // A log announces every change by default; answers are announced below, once complete.
            role="log"
            aria-live="off"
            aria-label="Conversation"
            tabIndex={0}
            className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none] focus-visible:-outline-offset-2"
          >
            <ScrollEdge />
            {/* Headings in answers start one level below this one. */}
            <h2 className="sr-only">Conversation</h2>
            <div className="mx-auto grid w-full max-w-3xl gap-6 px-gutter py-6">
              {isFolded && (clearedAt > 0 || timeline.hasMore) && (
                <Button
                  size="sm"
                  variant="outline"
                  className="justify-self-center"
                  onClick={() => {
                    const log = viewport.current;
                    if (log) keepPlace(log);
                    setUnfolded(divider.key);
                    if (clearedAt === 0) void earlier.load(log);
                    // The button is gone now.
                    log?.focus({ preventScroll: true });
                  }}
                >
                  Show earlier messages
                </Button>
              )}
              {!isFolded && timeline.hasMore && (
                <Button
                  size="sm"
                  variant="outline"
                  className="justify-self-center"
                  loading={earlier.loading}
                  onClick={() => {
                    void earlier.load(viewport.current);
                  }}
                >
                  Load earlier
                </Button>
              )}
              {timeline.items.length === 0 && !timeline.hasMore && (
                <EmptyState
                  headingAs="h3"
                  brand
                  className="border-none py-16"
                  title="Nothing said yet"
                  description={
                    blocked ?? 'Send a message to start. The machine is created with your first message.'
                  }
                />
              )}
              <ThreadPrimitive.Messages>
                {({ message }) => {
                  const Message = MESSAGES[message.role];
                  return <Message />;
                }}
              </ThreadPrimitive.Messages>
              {turn && (
                <TurnStatusLine
                  status={turn.status}
                  machine={session.machine}
                  waitsFor={agentState(timeline)?.waitsFor ?? null}
                />
              )}
            </div>
            <JumpToLatest end={endOf(timeline)} />
          </ThreadPrimitive.Viewport>
          <div aria-live="polite" className="sr-only">
            {latestAnswer(timeline)}
          </div>
          <div className="mx-auto grid w-full max-w-3xl gap-2 px-gutter pt-2 pb-2 max-md:px-3">
            <ConnectionBanner connection={connection} onReconnect={onReconnect} />
            {access === 'write' && (
              <PendingApprovalBar ids={pendingApprovals(timeline).map(({ id }) => id)} />
            )}
            <ActivityIndicator timeline={timeline} sessionId={session.id} />
          </div>
          <Composer
            draftKey={session.id}
            images={images}
            autoFocus={starting}
            disabledReason={blocked}
            tools={
              blocked === null &&
              !starting && (
                <AddRepositoryButton
                  org={org}
                  session={session}
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    focusComposer();
                  }}
                />
              )
            }
            isRunning={!isFree}
            sendNote={sendNote}
            stopping={stoppingTurnId !== null && stoppingTurnId === turn?.id}
            onStop={
              turn && access === 'write' && !starting
                ? () => {
                    stop(turn.id);
                  }
                : null
            }
            suggestDirectives={session.harness === 'fake'}
            commands={commands}
            onCommand={(text) => {
              if (text !== CLEAR.command) return false;
              setClearing(true);
              return true;
            }}
            choices={
              blocked === null &&
              models &&
              modes && (
                <>
                  <ModelMenu
                    view={models}
                    choice={{ model, reasoningEffort }}
                    disabled={choosing}
                    note={note}
                    onChange={choose}
                  />
                  <ModeMenu
                    view={modes}
                    mode={permissionMode}
                    disabled={choosing}
                    note={note}
                    onChange={(mode) => {
                      choose({ permissionMode: mode });
                    }}
                  />
                  <LimitIndicator accountId={session.harnessAccountId} refresh={timeline.limitsSeq} />
                </>
              )
            }
          />
        </ThreadPrimitive.Root>
        {clearing && (
          <ClearConversationDialog
            org={org}
            session={session}
            busy={turn !== null}
            onClose={() => {
              setClearing(false);
            }}
            onFocusBack={focusComposer}
          />
        )}
      </AssistantRuntimeProvider>
    </ChatContext>
  );
}

/** While the end is out of sight. With a dot once something came that the person has not scrolled to. */
function JumpToLatest({ end }: { end: string }) {
  const isAtBottom = useThreadViewport((viewport) => viewport.isAtBottom);
  const [seen, setSeen] = useState(end);
  if (isAtBottom && seen !== end) setSeen(end);
  const hasNews = !isAtBottom && seen !== end;
  return (
    <div className="pointer-events-none sticky bottom-4 flex h-0 items-end justify-center">
      <ThreadPrimitive.ScrollToBottom asChild>
        <Button
          size="sm"
          variant="outline"
          className={cn(
            'pointer-events-auto rounded-full shadow-md',
            'transition-[color,background-color,border-color,opacity,scale,visibility]',
            'disabled:invisible disabled:scale-90 disabled:opacity-0',
          )}
        >
          <ArrowDown aria-hidden />
          Jump to latest
          {hasNews && (
            <span className="size-2 animate-mark-in rounded-full bg-brand">
              <span className="sr-only">. There is something new.</span>
            </span>
          )}
        </Button>
      </ThreadPrimitive.ScrollToBottom>
    </div>
  );
}

function ConnectionBanner({ connection, onReconnect }: Pick<ChatThreadProps, 'connection' | 'onReconnect'>) {
  const online = useOnline();
  // Then the page says so already.
  if (connection === 'reconnecting' && !online) return null;
  if (connection === 'reconnecting') {
    return (
      <Alert variant="info" title="Reconnecting" className="arrive py-2.5">
        The agent keeps working. New messages appear once the connection is back.
      </Alert>
    );
  }
  if (connection === 'closed') {
    return (
      <Alert
        variant="warning"
        title="Live updates have stopped"
        className="arrive py-2.5"
        action={
          <Button size="sm" variant="outline" onClick={onReconnect}>
            Reconnect
          </Button>
        }
      >
        The agent keeps working, but this page does not show it.
      </Alert>
    );
  }
  return null;
}

/** Tells about a question that may be out of sight, without taking the focus from the composer. */
function PendingApprovalBar({ ids }: { ids: string[] }) {
  const [first] = ids;
  return (
    <div role="status">
      {first !== undefined && (
        <div className="arrive flex items-center justify-between gap-3 rounded-lg border border-warning/25 bg-warning/5 py-1.5 pr-1.5 pl-3 text-sm">
          <span className="flex items-center gap-2">
            <ShieldQuestion aria-hidden className="size-4 shrink-0 text-warning" />
            {ids.length === 1
              ? 'The agent needs your approval'
              : `The agent needs ${String(ids.length)} approvals`}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const card = document.getElementById(approvalCardId(first));
              card?.scrollIntoView({ block: 'nearest' });
              card?.focus({ preventScroll: true });
            }}
          >
            Review
          </Button>
        </div>
      )}
    </div>
  );
}
