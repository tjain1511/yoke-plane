import { AssistantRuntimeProvider, ThreadPrimitive, useThreadViewport } from '@assistant-ui/react';
import {
  type Activity,
  compactCommand,
  type MachineView,
  type Session,
  type TurnChange,
} from '@yoke/contracts';
import { Alert, Button, cn, EmptyState, ScrollEdge, toast, useArrivals } from '@yoke/ui';
import { ArrowDown, MessageCircleQuestionMark, ShieldQuestion } from 'lucide-react';
import {
  type Dispatch,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AddRepositoryButton } from '../git/repository-list.tsx';
import { errorMessage } from '../../api/api-error.ts';
import { useSessionPlugins } from '../../api/plugins-queries.ts';
import { useAnswerApproval, useHarnessModels } from '../../api/queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { useOnline } from '../../lib/use-online.ts';
import { useServices } from '../../services.tsx';
import { previewOf } from '../attachments/image-drafts.ts';
import { useComposerImages } from '../attachments/use-composer-images.ts';
import { modesOf } from '../models/modes.ts';
import { ModelMenu, ModeMenu } from '../models/turn-choices.tsx';
import { LimitIndicator } from '../usage/account-limits.tsx';
import { useConnectorNames } from '../connectors/use-connector-names.ts';
import { agentState, countKinds, isRunning, nextMessageNote } from './activities.ts';
import { ActivityIndicator } from './activity-list.tsx';
import { ChatContext, type ChatContextValue, type MessageWait } from './chat-context.ts';
import { ClearConversationDialog } from './clear-dialog.tsx';
import { Composer } from './composer.tsx';
import { CLEAR, commandsOf, compactDirective } from './directives.ts';
import type { Outgoing } from './drafts.ts';
import { approvalCardId, focusComposer } from './focus.ts';
import { keepPlace } from './keep-place.ts';
import { AssistantMessage, NoticeMessage, UserMessage } from './messages.tsx';
import { useChatRuntime } from './runtime.ts';
import {
  activeTurn,
  lastCleared,
  lastUserMessage,
  openQuestions,
  pendingApprovals,
  type Timeline,
  type TimelineAction,
  type TimelineItem,
  type Turn,
  type UserItem,
} from './timeline.ts';
import { StopDialog } from './stop-dialog.tsx';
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

/** The newest message that was sent from this page. */
const lastSent = ({ items }: Timeline) =>
  items.findLast((item) => item.kind === 'user' && item.idempotencyKey !== null)?.key ?? null;

/** The turn of a message that waits for the one that runs. */
function waitingTurn({ turns }: Timeline, active: Turn | null, { turnId }: UserItem): Turn | undefined {
  return turns.find(({ id, status }) => id === turnId && id !== active?.id && status === 'queued');
}

function waitNote(active: Turn, queued: Turn): string {
  if (active.waiting) return 'Waits for what still runs';
  return queued.hurried ? 'The agent reads this after this step' : 'Waits until the agent is done';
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
  /** What the next message is about. */
  about?: Activity | null;
  onAboutChange?: (about: Activity | null) => void;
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
  about = null,
  onAboutChange,
}: ChatThreadProps) {
  const { api, imageUrl } = useServices();
  const answerApproval = useAnswerApproval(org, session.id);
  const [stopped, setStopped] = useState<{ turnId: string; keepBackground: boolean } | null>(null);
  const [askingToStop, setAskingToStop] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const arrivals = useArrivals(!starting);
  const earlier = useEarlierEvents(org, session.id, timeline, dispatch);
  const turn = activeTurn(timeline);
  const blocked = disabledReason(access, session);
  const models = useHarnessModels(org, session.projectId).data?.items.find(
    ({ harness }) => harness === session.harness,
  );
  const modes = models && modesOf(models, session);
  const plugins = useSessionPlugins(org, session.id).data?.items;
  const commands = useMemo(() => {
    const compact = models && compactDirective(models.compaction);
    return [CLEAR, ...(compact ? [compact] : []), ...commandsOf(plugins ?? [])];
  }, [plugins, models]);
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

  const support = models?.background ?? { messages: false, keepsBackground: false };
  const nextToIt = timeline.activities.filter(
    (activity) => activity.turnId === turn?.id && isRunning(activity),
  );

  /** The agent has nothing to do, and each of the others has its own Stop. */
  const onlyBackground =
    turn?.waiting === true && nextToIt.length > 0 && nextToIt.every(({ stoppable }) => stoppable);

  const images = useComposerImages({
    ...{ draftKey: session.id, org, projectId: session.projectId, view: models, model },
    enabled: blocked === null,
  });
  useImperativeHandle(addImages, () => images.add);

  const sendNote = nextMessageNote(timeline);

  const post = (key: string, { body, attachments, about, sendNow }: Outgoing) => {
    const attachmentIds = attachments.map(({ id }) => id);
    const input = {
      body,
      ...(attachmentIds.length > 0 && { attachmentIds }),
      ...(about && { about: { turnId: about.turnId, activityId: about.activityId } }),
      ...(sendNow && { sendNow }),
    };
    api.postMessage(org, session.id, input, key).then(
      ({ messageId, turnId }) => {
        dispatch({ type: 'accepted', key, messageId, turnId });
      },
      (error: unknown) => {
        dispatch({ type: 'send_failed', key, error: errorMessage(error) });
      },
    );
  };
  const asked = openQuestions(timeline);
  const send = (outgoing: Outgoing) => {
    const key = crypto.randomUUID();
    const message = { ...outgoing, ...(asked.length > 0 && { sendNow: true }) };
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
  const stop = (turnId: string, { keepBackground } = { keepBackground: false }) => {
    setStopped({ turnId, keepBackground });
    focusComposer();
    api.interruptTurn(org, session.id, turnId, { keepBackground }).catch((error: unknown) => {
      setStopped(null);
      toast({ variant: 'destructive', title: 'The turn was not stopped', description: errorMessage(error) });
    });
  };

  const isStopping =
    stopped !== null && stopped.turnId === turn?.id && !(stopped.keepBackground && turn.waiting === true);

  const chat: ChatContextValue = {
    session,
    access,
    connectors,
    connectorIds,
    models,
    modes,
    shownTurn,
    imageUrl: (id) => previewOf(id) ?? imageUrl(org, session.id, id),
    canSend: blocked === null && turn === null,
    answerApproval,
    openQuestions: new Set(asked),
    say:
      blocked === null
        ? (body) => {
            send({ body, attachments: [] });
            focusComposer();
          }
        : null,
    waitOf: (item) => {
      const queued = waitingTurn(timeline, turn, item);
      if (!queued || !turn) return null;
      const canHurry =
        // The harness shortens the conversation between two turns, and not while the agent works.
        !compactCommand(item.body) &&
        support.messages &&
        turn.status !== 'queued' &&
        !turn.waiting &&
        !queued.hurried &&
        !turn.outdated;
      return {
        note: waitNote(turn, queued),
        sendNow:
          canHurry && access === 'write'
            ? () => api.sendNow(org, session.id, queued.id).then(() => undefined)
            : null,
        takeBack:
          access === 'write'
            ? () => api.interruptTurn(org, session.id, queued.id).then(() => undefined)
            : null,
      } satisfies MessageWait;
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
      if (last) send({ body: last.body, attachments: last.attachments, about: last.about });
      focusComposer();
    },
    retryableTurnId: retryableTurnId(timeline),
    latestMachine: latestMachine(timeline),
  };

  const runtime = useChatRuntime({
    items: isFolded ? timeline.items.slice(clearedAt) : timeline.items,
    isRunning: turn !== null && turn.waiting !== true,
    queues: true,
    isDisabled: blocked !== null,
    onSend: (body) => {
      send({
        ...{ body, attachments: images.take() },
        // That is about the whole conversation.
        ...(about &&
          !compactCommand(body) && {
            about: { turnId: about.turnId, activityId: about.id, title: about.title },
          }),
      });
      onAboutChange?.(null);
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
                  stopped={turn.stopped === true}
                />
              )}
            </div>
            <JumpToLatest end={endOf(timeline)} sent={lastSent(timeline)} />
          </ThreadPrimitive.Viewport>
          <div aria-live="polite" className="sr-only">
            {latestAnswer(timeline)}
          </div>
          <div className="mx-auto grid w-full max-w-3xl gap-2 px-gutter pt-2 pb-2 max-md:px-3">
            <ConnectionBanner connection={connection} onReconnect={onReconnect} />
            {access === 'write' && (
              <PendingApprovalBar
                approvals={pendingApprovals(timeline).flatMap(({ id, questions }) => (questions ? [] : id))}
                questions={[
                  ...pendingApprovals(timeline).flatMap(({ id, questions }) => (questions ? id : [])),
                  ...asked,
                ]}
              />
            )}
            <ActivityIndicator {...{ org, session, timeline }} canStop={access === 'write'} />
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
            sendNote={sendNote}
            about={
              about && {
                title: about.title,
                onRemove: () => {
                  onAboutChange?.(null);
                  focusComposer();
                },
              }
            }
            stopping={isStopping}
            onStop={
              turn && access === 'write' && !starting && !onlyBackground
                ? () => {
                    if (nextToIt.length === 0) stop(turn.id);
                    else if (turn.waiting || !support.keepsBackground) setAskingToStop(true);
                    // What runs next to it is stopped where it is listed.
                    else stop(turn.id, { keepBackground: true });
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
        {askingToStop && turn && nextToIt.length > 0 && (
          <StopDialog
            running={countKinds(nextToIt, ' and ')}
            answered={turn.waiting === true}
            onStop={() => {
              stop(turn.id);
            }}
            onClose={() => {
              setAskingToStop(false);
            }}
            onFocusBack={focusComposer}
          />
        )}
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
function JumpToLatest({ end, sent }: { end: string; sent: string | null }) {
  const isAtBottom = useThreadViewport((viewport) => viewport.isAtBottom);
  const scrollToBottom = useThreadViewport((viewport) => viewport.scrollToBottom);
  const [before] = useState(sent);
  // The library does so for a message that starts something. One can also be sent while something runs.
  useEffect(() => {
    if (sent !== null && sent !== before) scrollToBottom();
  }, [sent, before, scrollToBottom]);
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
function PendingApprovalBar({ approvals, questions }: { approvals: string[]; questions: string[] }) {
  const [first] = [...approvals, ...questions];
  const isQuestion = approvals.length === 0;
  const Icon = isQuestion ? MessageCircleQuestionMark : ShieldQuestion;
  const count = isQuestion ? questions.length : approvals.length;
  return (
    <div role="status">
      {first !== undefined && (
        <div
          className={cn(
            'arrive flex items-center justify-between gap-3 rounded-lg border py-1.5 pr-1.5 pl-3 text-sm',
            isQuestion ? 'border-info/25 bg-info/5' : 'border-warning/25 bg-warning/5',
          )}
        >
          <span className="flex items-center gap-2">
            <Icon aria-hidden className={cn('size-4 shrink-0', isQuestion ? 'text-info' : 'text-warning')} />
            {isQuestion
              ? count === 1
                ? 'The agent has a question for you'
                : `The agent has ${String(count)} questions for you`
              : count === 1
                ? 'The agent needs your approval'
                : `The agent needs ${String(count)} approvals`}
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
