import {
  type CloneProgress,
  type Activity,
  type AgentQuestion,
  type Approval,
  type Artifact,
  type Attachment,
  type ConnectorDenialCode,
  type BudgetLevel,
  type BudgetScope,
  foldEvents,
  type GitCloneProblem,
  type Compaction,
  type HookRun,
  type InterruptReason,
  type LimitHit,
  type ListeningPort,
  type MachineServer,
  type MachineView,
  type Message,
  type MessageAbout,
  type ModelChoice,
  type PermissionMode,
  type Session,
  type SessionEvent,
  type SessionEventEnvelope,
  type SessionProvider,
  type PullRequest,
  type SessionRepository,
  type SessionSnapshot,
  type SessionState,
  sessionState,
  type SessionStatus,
  type StoredSessionEvent,
  type TurnChange,
  type TurnCost,
  type TurnStatus,
} from '@yoke/contracts';
import type { Outgoing } from './drafts.ts';
import { isGatewayCall } from '../connectors/connectors.ts';
import { repositoriesOf } from '../git/repositories.ts';

/** Stored events as the browser keeps them. */
export type TimelineEvent = Pick<SessionEventEnvelope, 'seq' | 'event'>;

/**
 * What a session view shows, built only from the session's events and the person's own sends.
 * Pure: the same events always give the same timeline, whether they arrived one by one or in a
 * snapshot, because both go through `applyStored`.
 */
export interface Timeline {
  /** Null until the first snapshot. */
  session: Session | null;
  /** The events behind `items`, folded. Kept to build the items again when older ones are loaded. */
  events: readonly TimelineEvent[];
  /** The server has events from before the first of `events`. */
  hasMore: boolean;
  /** The machine as of `events`; the next `machine.status` is compared with it. */
  machine: MachineView | null;
  items: readonly TimelineItem[];
  /** Everything that ran next to the agent, as far as this page knows, in the order it became known. */
  activities: readonly Activity[];
  /** The key of the one that did something last. Null: none did, as far as this page knows. */
  newestActivity: string | null;
  /** In the order they became known. */
  turns: readonly Turn[];
  /** The event that last changed what is known about the limits of the plan. 0: none did. */
  limitsSeq: number;
  /** The last event about the repository. */
  repositorySeq: number;
  /** The last event about an artifact. */
  artifactSeq: number;
  /** The last event about something that did not work, or works again. */
  resourceSeq: number;
  /** The last event about what listens on the machine. */
  portsSeq: number;
  /** The last news about MCP servers on the machine. */
  serversSeq: number;
  /** The newest event seen. An event at or below it is a repeat. */
  lastSeq: number;
}

/** With what it was started with, once it is known. A null model or effort: the harness's own. */
export interface Turn extends TurnChange {
  id: string;
  status: TurnStatus;
  /** The agent has answered, and something that it left running goes on. */
  waiting?: boolean | undefined;
  /** It has not answered: a person stopped the agent alone. */
  stopped?: boolean | undefined;
  /** A person wants its message to be read in the turn that runs. */
  hurried?: boolean;
  /** Something else was chosen for the next messages since it began. */
  outdated?: boolean;
  /** The model that the harness says it used. */
  reportedModel?: string;
  /** What it used, once it has ended. */
  cost?: TurnCost;
}

export type TimelineItem = UserItem | AssistantItem | NoticeItem;

export interface UserItem {
  kind: 'user';
  key: string;
  /** Empty for one that only has images. */
  body: string;
  attachments: readonly Attachment[];
  /** The subagent or the command that it is about. */
  about?: MessageAbout | undefined;
  /** Null until the server has confirmed the message. */
  messageId: string | null;
  /** The turn that it got. Null until it is known. */
  turnId: string | null;
  /** Set for a message sent from this page; reused when sending is tried again. */
  idempotencyKey: string | null;
  delivery: 'sent' | 'sending' | 'failed';
  /** Why delivery failed. */
  error: string | null;
}

/** What the agent said and did in one turn without interruption by another item. */
export interface AssistantItem {
  kind: 'assistant';
  key: string;
  turnId: string | null;
  parts: readonly AssistantPart[];
}

export type AssistantPart =
  | TextPart
  | ToolPart
  | ApprovalPart
  | QuestionPart
  | DeniedPart
  | SkillPart
  | CommandPart
  | HookPart
  | CompactedPart
  | ActivityPart;

export interface TextPart {
  type: 'text';
  key: string;
  text: string;
  /** Still growing; `message.completed` replaces the text. */
  streaming: boolean;
  messageId: string | null;
  /** Written to a subagent by a person. Missing: the agent said it. */
  from?: 'person';
}

export interface ToolPart {
  type: 'tool';
  key: string;
  callId: string;
  connector: string;
  tool: string;
  arguments: unknown;
  /** `stopped`: the turn ended before the tool did. */
  status: 'running' | 'ok' | 'failed' | 'stopped';
  output: string | null;
  error: string | null;
  approval: Approval | null;
}

/** An approval whose tool call is not in the events this page has. */
export interface ApprovalPart {
  type: 'approval';
  key: string;
  approval: Approval;
}

/** Questions that the agent does not wait for. The next message is the answer. */
export interface QuestionPart {
  type: 'question';
  key: string;
  questions: readonly AgentQuestion[];
}

/** A subagent or a command, where it was started. Takes the place of the call that started it. */
export interface ActivityPart {
  type: 'activity';
  key: string;
  activity: Activity;
  /** What a subagent said and did, and what it started itself. */
  parts: readonly AssistantPart[];
  /** The newest output of a command. */
  output: string | null;
}

export interface DeniedPart {
  type: 'denied';
  key: string;
  connector: string;
  tool: string | null;
  reason: string;
  code?: ConnectorDenialCode | undefined;
}

/** The agent opened one of the skills of the session. */
export interface SkillPart {
  type: 'skill';
  key: string;
  skill: string;
}

/** The message was a command of a plugin, and the agent got its text. */
export interface CommandPart {
  type: 'command';
  key: string;
  command: string;
}

/** A hook of a plugin ran on the machine. */
export interface HookPart {
  type: 'hook';
  key: string;
  run: HookRun;
}

/** The harness shortened what the agent has of the conversation. */
export interface CompactedPart {
  type: 'compacted';
  key: string;
  compaction: Compaction;
}

export type MachinePhase = 'start' | 'pause' | 'resume' | 'end';

export type Notice =
  | { type: 'machine'; phase: MachinePhase; machine: MachineView }
  | { type: 'new_machine'; generation: number }
  /** With `limit` when a limit of the plan ended it. */
  | { type: 'turn_failed'; turnId: string; error: string; limit?: LimitHit }
  /** `reason` is null when it is not known. */
  | {
      type: 'turn_interrupted';
      turnId: string;
      reason: InterruptReason | null;
      /** The agent was done, and only what it had left running was ended. */
      backgroundOnly?: boolean;
    }
  | ({ type: 'denied' } & Pick<DeniedPart, 'connector' | 'tool' | 'reason' | 'code'>)
  | ({ type: 'model_changed'; reason: 'user' | 'not_allowed' } & ModelChoice)
  | { type: 'mode_changed'; reason: 'user' | 'not_allowed'; permissionMode: PermissionMode | null }
  | { type: 'moved'; from: SessionProvider; to: SessionProvider }
  /** The agent does not know what is above. */
  | { type: 'cleared' }
  | {
      type: 'budget';
      scope: BudgetScope;
      level: Exclude<BudgetLevel, 'ok'>;
      percent: number;
      resetsAt: string;
    }
  /** The steps of one clone share a notice, which shows the latest of them. */
  | {
      type: 'repository';
      state: 'cloning' | 'cloned' | 'failed' | 'stopped';
      repository: SessionRepository;
      problem: GitCloneProblem | null;
      /** It was on a machine before, which is gone. */
      replaced: boolean;
      /** Of one that goes on, once the machine said how far it is. */
      progress: CloneProgress | null;
      seconds: number | null;
      missingRef: string | null;
    }
  /** Something that the agent starts without, or has again when there is no problem. */
  | ({ type: 'resource' } & Pick<Extract<SessionEvent, { type: 'resource.changed' }>, 'resource' | 'problem'>)
  /** MCP servers on the machine that are not simply used. */
  | { type: 'servers'; servers: readonly MachineServer[] }
  | { type: 'repository_added'; fullName: string }
  | { type: 'repository_removed'; fullName: string; deleteFiles: boolean }
  | { type: 'committed'; subject: string; branch: string | null }
  | { type: 'pushed'; branch: string; commits: number }
  | { type: 'pull_request'; before: PullRequest['state'] | null; pullRequest: PullRequest }
  | { type: 'artifact'; artifact: Artifact }
  /** Servers on the machine that were not there before. */
  | { type: 'ports_opened'; ports: readonly ListeningPort[] }
  /** A program opened a link in the browser of the desktop. */
  | { type: 'browser_opened'; site: string }
  /** The agent wants a person to do something there. */
  | { type: 'browser_asked'; id: string; text: string }
  | { type: 'system'; messageId: string; text: string };

export interface NoticeItem {
  kind: 'notice';
  key: string;
  notice: Notice;
}

export type TimelineAction =
  | { type: 'event'; seq: number; event: SessionEvent }
  /** Events from before `before`, which was the first one when they were asked for. */
  | { type: 'earlier'; before: number; events: readonly TimelineEvent[]; hasMore: boolean }
  | { type: 'send'; key: string; message: Outgoing }
  | { type: 'resend'; key: string }
  | { type: 'accepted'; key: string; messageId: string; turnId: string }
  | { type: 'send_failed'; key: string; error: string }
  | { type: 'discard'; key: string }
  /** The answer to a change made on this page. */
  | { type: 'session'; session: Session };

export const EMPTY_TIMELINE: Timeline = {
  session: null,
  events: [],
  hasMore: false,
  machine: null,
  items: [],
  activities: [],
  newestActivity: null,
  turns: [],
  limitsSeq: 0,
  repositorySeq: 0,
  artifactSeq: 0,
  resourceSeq: 0,
  portsSeq: 0,
  serversSeq: 0,
  lastSeq: 0,
};

/** A session that was just started with a message, until its first events arrive. */
export const startedTimeline = (session: Session, message: Outgoing): Timeline => ({
  ...EMPTY_TIMELINE,
  session,
  machine: session.machine,
  items: [
    {
      kind: 'user',
      key: 'first',
      ...message,
      messageId: null,
      turnId: null,
      idempotencyKey: null,
      delivery: 'sent',
      error: null,
    },
  ],
  turns: [{ id: 'first', status: 'queued' }],
});

export const isFinished = (status: TurnStatus) =>
  status === 'completed' ||
  status === 'failed' ||
  status === 'interrupted' ||
  status === 'cancelled' ||
  // Another turn has the answer.
  status === 'joined';

/** Turns run one at a time, so the oldest unfinished one is the one at work. */
export const activeTurn = (timeline: Timeline): Turn | null =>
  timeline.turns.find(({ status }) => !isFinished(status)) ?? null;

export const lastUserMessage = (timeline: Timeline): UserItem | null =>
  timeline.items.findLast((item) => item.kind === 'user') ?? null;

export const approvalOf = (part: AssistantPart): Approval | null =>
  part.type === 'tool' || part.type === 'approval' ? part.approval : null;

/** These parts and everything inside them. */
export const allParts = (parts: readonly AssistantPart[]): AssistantPart[] =>
  parts.flatMap((part) => (part.type === 'activity' ? [part, ...allParts(part.parts)] : [part]));

export const pendingApprovals = (timeline: Timeline): Approval[] =>
  timeline.items
    .flatMap((item) => (item.kind === 'assistant' ? allParts(item.parts) : []))
    .flatMap((part) => approvalOf(part) ?? [])
    .filter(({ status }) => status === 'pending');

/** The keys of the questions that nobody has answered: no message of a person came after them. */
export function openQuestions({ items }: Timeline): string[] {
  const since = items.slice(items.findLastIndex(({ kind }) => kind === 'user') + 1);
  return since
    .flatMap((item) => (item.kind === 'assistant' ? allParts(item.parts) : []))
    .flatMap((part) => (part.type === 'question' ? part.key : []));
}

/** What the session does. The API says the same of the sessions in a list. */
export const stateOf = (timeline: Timeline, status: SessionStatus): SessionState =>
  sessionState(
    status,
    activeTurn(timeline) ?? timeline.turns.at(-1) ?? null,
    pendingApprovals(timeline).length > 0,
  );

/** Why the latest turn that failed did. */
export function lastFailure({ items }: Timeline): string | null {
  const last = items.findLast((item) => item.kind === 'notice' && item.notice.type === 'turn_failed');
  return last?.kind === 'notice' && last.notice.type === 'turn_failed' ? last.notice.error : null;
}

/** An ID of the harness is only unique within its turn. */
export const activityKey = ({ turnId, id }: Pick<Activity, 'turnId' | 'id'>) => `activity:${turnId}:${id}`;

export function timelineReducer(timeline: Timeline, action: TimelineAction): Timeline {
  switch (action.type) {
    case 'event':
      return applyEvent(timeline, action.event, action.seq);
    case 'earlier':
      return prepend(timeline, action);
    case 'session': {
      // An answer from before the machine was replaced would take the page back in time.
      const isStale = (action.session.machine?.generation ?? Infinity) < (timeline.machine?.generation ?? 0);
      return isStale ? timeline : { ...timeline, session: action.session };
    }
    case 'send':
      return {
        ...timeline,
        items: [
          ...timeline.items,
          {
            kind: 'user',
            key: action.key,
            ...action.message,
            messageId: null,
            turnId: null,
            idempotencyKey: action.key,
            delivery: 'sending',
            error: null,
          },
        ],
      };
    case 'resend':
      return patchUser(timeline, action.key, { delivery: 'sending', error: null });
    case 'send_failed':
      return patchUser(timeline, action.key, { delivery: 'failed', error: action.error });
    case 'discard':
      return {
        ...timeline,
        items: timeline.items.filter((item) => item.key !== action.key || isDelivered(item)),
      };
    case 'accepted':
      return accept(timeline, action);
  }
}

const isDelivered = (item: TimelineItem) => item.kind !== 'user' || item.messageId !== null;

/** The event for a message can arrive before the answer to the request that sent it. */
function patchUser(
  timeline: Timeline,
  key: string,
  change: Pick<UserItem, 'delivery' | 'error'> &
    Partial<Pick<UserItem, 'attachments' | 'about' | 'messageId' | 'turnId'>>,
): Timeline {
  return {
    ...timeline,
    items: timeline.items.map((item) =>
      item.kind === 'user' && item.key === key && !isDelivered(item) ? { ...item, ...change } : item,
    ),
  };
}

function accept(
  timeline: Timeline,
  { key, messageId, turnId }: { key: string; messageId: string; turnId: string },
): Timeline {
  const known = timeline.items.some((item) => item.kind === 'user' && item.messageId === messageId);
  const next = known
    ? { ...timeline, items: timeline.items.filter((item) => item.key !== key || isDelivered(item)) }
    : patchUser(timeline, key, { delivery: 'sent', error: null, messageId, turnId });
  return withTurn(next, turnId, 'queued', { onlyNew: true });
}

function applyEvent(timeline: Timeline, event: SessionEvent, seq: number): Timeline {
  if (event.type === 'snapshot') {
    // One from before what is on screen would take the view back in time.
    return seq < timeline.lastSeq ? timeline : applySnapshot(timeline, event, seq);
  }
  if (seq <= timeline.lastSeq) return timeline;
  const events = foldEvents([...timeline.events, { seq, event }]);
  // Named after the folded event, so that keys are the same after a reload.
  const place = events.at(-1)?.seq ?? seq;
  return applyStored({ ...timeline, events, lastSeq: seq }, event, place);
}

/** The effect of one stored event. The only way anything the server did gets on screen. */
function applyStored(timeline: Timeline, event: StoredSessionEvent, seq: number): Timeline {
  const next = applyEffect(timeline, event, seq);
  if (!('activityId' in event) || event.activityId === undefined) return next;
  return { ...next, newestActivity: activityKey({ turnId: event.turnId, id: event.activityId }) };
}

function applyEffect(timeline: Timeline, event: StoredSessionEvent, seq: number): Timeline {
  switch (event.type) {
    case 'message.created': {
      const next = withMessage(timeline, event.message, seq);
      const { role, turnId } = event.message;
      return role === 'user' && turnId ? withTurn(next, turnId, 'queued', { onlyNew: true }) : next;
    }
    case 'message.delta':
      return appendDelta(timeline, event.turnId, event.text, seq);
    case 'message.completed':
      return withMessage(timeline, { ...event.message, turnId: event.message.turnId ?? event.turnId }, seq);
    case 'tool.requested':
      return addTool(timeline, event);
    case 'tool.completed':
      return patchParts(timeline, (part, item) =>
        part.type === 'tool' && part.callId === event.callId && item.turnId === event.turnId
          ? {
              ...part,
              status: event.ok ? 'ok' : 'failed',
              output: event.text ?? null,
              error: event.error ?? null,
            }
          : part,
      );
    case 'skill.used': {
      const { turnId, skill, activityId } = event;
      return appendPart(timeline, turnId, { type: 'skill', key: `skill:${String(seq)}`, skill }, activityId);
    }
    case 'command.used': {
      const { turnId, command } = event;
      return appendPart(timeline, turnId, { type: 'command', key: `command:${String(seq)}`, command });
    }
    case 'hook.ran': {
      const { v: _v, type: _type, turnId, ...run } = event;
      return appendPart(timeline, turnId, { type: 'hook', key: `hook:${String(seq)}`, run });
    }
    case 'conversation.compacted': {
      const { v: _v, type: _type, turnId, ...compaction } = event;
      const key = `compacted:${String(seq)}`;
      return appendPart(timeline, turnId, { type: 'compacted', key, compaction });
    }
    case 'activity.updated':
      return withActivity(timeline, event.activity);
    case 'activity.message': {
      const { turnId, activityId, text, from } = event;
      const key = `text:${String(seq)}`;
      const part: TextPart = { type: 'text', key, text, streaming: false, messageId: null };
      return appendPart(timeline, turnId, { ...part, ...(from && { from }) }, activityId);
    }
    case 'activity.output': {
      const part = findActivity(timeline, event.turnId, event.activityId);
      return part ? replacePart(timeline, part, { ...part, output: event.tail }) : timeline;
    }
    case 'activity.progress': {
      const { turnId, activityId, at, tokens, model } = event;
      const known = timeline.activities.find(
        ({ id, ...other }) => id === activityId && other.turnId === turnId,
      );
      if (!known) return timeline;
      return withActivity(timeline, {
        ...known,
        ...(tokens !== undefined && { tokens }),
        ...(model !== undefined && { model }),
        lastActivityAt: at,
      });
    }
    case 'agent.state':
      return patchTurn(timeline, event.turnId, {
        waiting: event.state === 'waiting',
        stopped: event.stopped === true,
      });
    case 'question.asked': {
      const { turnId, questions, activityId } = event;
      return appendPart(
        timeline,
        turnId,
        { type: 'question', key: `question:${String(seq)}`, questions },
        activityId,
      );
    }
    case 'turn.hurried':
      return patchTurn(timeline, event.turnId, { hurried: true });
    case 'turn.joined': {
      const { turnId, into } = event;
      // What the agent says from here on is the answer to it, so it comes below it.
      const said = patchParts(timeline, (part, item) => (item.turnId === into ? settled(part) : part));
      // With its model and its mode, which are the ones of the session.
      return patchTurn(withTurn(said, turnId, 'joined'), into, { outdated: false });
    }
    case 'approval.required':
      return withTurn(withApproval(timeline, event.approval), event.turnId, 'awaiting_approval');
    case 'approval.resolved': {
      const next = withApproval(timeline, event.approval);
      const waiting = pendingApprovals(next).some(({ turnId }) => turnId === event.turnId);
      return waiting ? next : withTurn(next, event.turnId, 'running');
    }
    case 'turn.started': {
      const { turnId, model, reasoningEffort, permissionMode } = event;
      // Turns run one at a time, so what an earlier one left unfinished is over.
      const settledBefore = patchParts(timeline, (part, item) =>
        item.turnId === turnId ? part : endPart(part),
      );
      return patchTurn(withTurn(settledBefore, turnId, 'running'), turnId, {
        ...(model !== undefined && { model }),
        ...(reasoningEffort !== undefined && { reasoningEffort }),
        ...(permissionMode !== undefined && { permissionMode }),
      });
    }
    case 'turn.model':
      return patchTurn(timeline, event.turnId, { reportedModel: event.reportedModel });
    case 'turn.usage':
      // Only for a turn that nobody hears the end of. Its last event has the sum.
      return timeline;
    case 'turn.limits':
      // Shown for the account, by a request of its own.
      return { ...timeline, limitsSeq: seq };
    case 'session.model_changed': {
      const { model, reasoningEffort, reason } = event;
      const notice = { type: 'model_changed', model, reasoningEffort, reason } as const;
      return addNotice(outdated(timeline), `model:${String(seq)}`, notice);
    }
    case 'session.mode_changed': {
      const { permissionMode, reason } = event;
      const key = `mode:${String(seq)}`;
      return addNotice(outdated(timeline), key, { type: 'mode_changed', permissionMode, reason });
    }
    case 'session.moved': {
      const { from, to } = event;
      return addNotice(timeline, `moved:${String(seq)}`, { type: 'moved', from, to });
    }
    case 'session.cleared':
      return addNotice(timeline, `cleared:${String(seq)}`, { type: 'cleared' });
    case 'resource.changed': {
      const { resource, problem } = event;
      const notice = { type: 'resource', resource, problem } as const;
      return addNotice({ ...timeline, resourceSeq: seq }, `resource:${String(seq)}`, notice);
    }
    case 'servers.changed': {
      const next = { ...timeline, serversSeq: seq };
      const servers = event.servers.filter(
        ({ name, state }) => event.news.includes(name) && state !== 'connected' && state !== 'new',
      );
      if (servers.length === 0) return next;
      return addNotice(next, `servers:${String(seq)}`, { type: 'servers', servers });
    }
    case 'budget.warning': {
      const { scope, level, percent, resetsAt } = event;
      const notice = { type: 'budget', scope, level, percent, resetsAt } as const;
      return addNotice(timeline, `budget:${String(seq)}`, notice);
    }
    case 'turn.completed':
      return endTurn(timeline, event.turnId, 'completed', event.cost);
    case 'turn.failed': {
      const { turnId, error, limit, cost } = event;
      const failed = addNotice(endTurn(timeline, turnId, 'failed', cost), `turn:${turnId}`, {
        type: 'turn_failed',
        ...{ turnId, error },
        ...(limit && { limit }),
      });
      return limit ? { ...failed, limitsSeq: seq } : failed;
    }
    case 'turn.interrupted':
      return addNotice(endTurn(timeline, event.turnId, 'interrupted', event.cost), `turn:${event.turnId}`, {
        type: 'turn_interrupted',
        turnId: event.turnId,
        reason: event.reason ?? null,
        ...(event.backgroundOnly && { backgroundOnly: true }),
      });
    case 'ports.changed': {
      const next = { ...timeline, portsSeq: seq };
      const notice = { type: 'ports_opened', ports: event.opened } as const;
      return event.opened.length === 0 ? next : addNotice(next, `ports:${String(seq)}`, notice);
    }
    case 'browser.changed': {
      const { browser, news } = event;
      const machine = timeline.machine && { ...timeline.machine, browser };
      const session = timeline.session?.machine
        ? { ...timeline.session, machine: { ...timeline.session.machine, browser } }
        : timeline.session;
      const next = { ...timeline, machine, session };
      const key = `browser:${String(seq)}`;
      if (news === 'asked' && browser.asked) {
        const { id, text } = browser.asked;
        return addNotice(next, key, { type: 'browser_asked', id, text });
      }
      if (news === 'opened' && browser.opened) {
        return addNotice(next, key, { type: 'browser_opened', site: browser.opened.site });
      }
      return next;
    }
    case 'machine.status':
      return withMachine(timeline, event.machine, seq);
    case 'repository.status':
      return withRepository(timeline, event, seq);
    case 'repository.added':
      return addNotice(withRepositoryOf(timeline, event.repository, seq), `added:${String(seq)}`, {
        type: 'repository_added',
        fullName: event.repository.fullName,
      });
    case 'repository.removed': {
      const { repository, deleteFiles } = event;
      const { fullName } = repository;
      const next = { ...withoutRepository(timeline, repository), repositorySeq: seq };
      return addNotice(next, `removed:${String(seq)}`, { type: 'repository_removed', fullName, deleteFiles });
    }
    case 'repository.progress': {
      const { repositoryId, phase, percent } = event;
      const cloning = cloneOf(timeline, repositoryId);
      if (!cloning) return timeline;
      return patchNotice(timeline, cloning.key, { ...cloning.notice, progress: { phase, percent } });
    }
    case 'repository.changes':
      return { ...timeline, repositorySeq: seq };
    case 'repository.committed': {
      const { commit, repository } = event;
      return addNotice(withRepositoryOf(timeline, repository, seq), `committed:${String(seq)}`, {
        type: 'committed',
        subject: commit.subject,
        branch: repository.branch,
      });
    }
    case 'repository.pushed': {
      const { branch, commits, repository } = event;
      return addNotice(withRepositoryOf(timeline, repository, seq), `pushed:${String(seq)}`, {
        type: 'pushed',
        branch,
        commits,
      });
    }
    case 'repository.pull_request': {
      const { before, repository } = event;
      const { pullRequest } = repository;
      const next = withRepositoryOf(timeline, repository, seq);
      // That its checks ended or that somebody changed its title is not worth a line.
      if (!pullRequest || pullRequest.state === before) return next;
      return addNotice(next, `pull_request:${String(seq)}`, { type: 'pull_request', before, pullRequest });
    }
    case 'artifact.saved':
      return addNotice({ ...timeline, artifactSeq: seq }, `artifact:${String(seq)}`, {
        type: 'artifact',
        artifact: event.artifact,
      });
    case 'session.updated':
      return { ...timeline, session: event.session };
    case 'connector.denied': {
      const { turnId, connector, tool, reason, code } = event;
      const denial = { connector, tool, reason, ...(code && { code }) };
      const key = `denied:${String(seq)}`;
      return turnId === null
        ? addNotice(timeline, key, { type: 'denied', ...denial })
        : appendPart(timeline, turnId, { type: 'denied', key, ...denial });
    }
  }
}

// ---------------------------------------------------------------- Snapshot and earlier events

/** Live events come without one, and both have to be the same. */
const withoutTime = ({ seq, event }: TimelineEvent): TimelineEvent => ({ seq, event });

function applySnapshot(timeline: Timeline, snapshot: SessionSnapshot, seq: number): Timeline {
  const window = snapshot.timeline.map(withoutTime);
  const first = window[0]?.seq;
  // Older events that are already loaded stay, unless some are missing between them and these.
  const older =
    first !== undefined && timeline.lastSeq >= first ? timeline.events.filter((e) => e.seq < first) : [];
  const hasMore = older.length > 0 ? timeline.hasMore : snapshot.hasMore;
  const rebuilt = rebuild(timeline, [...older, ...window], snapshot.activities);
  return {
    ...withOutside(rebuilt, snapshot.activeTurn ? [snapshot.activeTurn] : [], snapshot.pendingApprovals),
    session: snapshot.session,
    hasMore,
    lastSeq: seq,
  };
}

function prepend(
  timeline: Timeline,
  { before, events, hasMore }: Extract<TimelineAction, { type: 'earlier' }>,
): Timeline {
  // A snapshot has replaced the events these belonged to.
  if (timeline.events[0]?.seq !== before) return timeline;
  const rebuilt = rebuild(timeline, [...events.map(withoutTime), ...timeline.events], timeline.activities);
  return {
    ...withOutside(rebuilt, timeline.turns, pendingApprovals(timeline)),
    session: timeline.session,
    hasMore,
    lastSeq: timeline.lastSeq,
  };
}

/** Applies all events from the start, and gives the messages sent from this page their place. */
function rebuild(
  timeline: Timeline,
  events: readonly TimelineEvent[],
  /** As they are after the last of the events. They tell about one whose start is not among them. */
  activities: readonly Activity[],
): Timeline {
  const next = events.reduce((current, { seq, event }) => applyStored(current, event, seq), {
    ...EMPTY_TIMELINE,
    activities,
  });
  const own = timeline.items.filter(
    (item): item is UserItem => item.kind === 'user' && item.idempotencyKey !== null,
  );
  const known = new Set(timeline.items.map((item) => (item.kind === 'user' ? item.messageId : null)));
  const placed = new Set<TimelineItem>();
  const items = next.items.map((item): TimelineItem => {
    if (item.kind !== 'user') return item;
    const { messageId } = item;
    const sent = own.find(
      (other) =>
        !placed.has(other) &&
        // Sent, but the answer that names the ID got lost.
        (other.messageId === messageId ||
          (other.messageId === null && isSame(other, item) && !known.has(messageId))),
    );
    if (!sent) return item;
    placed.add(sent);
    return {
      ...{ ...sent, attachments: item.attachments, about: item.about, turnId: item.turnId },
      ...{ messageId, delivery: 'sent', error: null },
    };
  });
  return { ...next, events, items: [...items, ...own.filter((item) => !placed.has(item))] };
}

/** Adds what is known about turns and approvals that began before the events at hand. */
function withOutside(timeline: Timeline, turns: readonly Turn[], approvals: readonly Approval[]): Timeline {
  const isKnown = ({ id }: Turn) => timeline.turns.some((turn) => turn.id === id);
  const start: Timeline = {
    ...timeline,
    turns: [...turns.filter((turn) => !isKnown(turn)), ...timeline.turns],
  };
  const next = turns.reduce(
    (current, { id, status, waiting, stopped }) =>
      patchTurn(withTurn(current, id, status), id, {
        ...(waiting !== undefined && { waiting }),
        ...(stopped !== undefined && { stopped }),
      }),
    start,
  );
  return approvals.reduce(withApproval, next);
}

// ---------------------------------------------------------------- Messages

/** Adds a stored message, or puts it in the place of what stood for it so far. */
function withMessage(timeline: Timeline, message: Message, seq: number): Timeline {
  if (message.role === 'user') return withUserMessage(timeline, message);
  if (message.role === 'system') {
    return addNotice(timeline, `message:${message.id}`, {
      type: 'system',
      messageId: message.id,
      text: message.body,
    });
  }

  const place =
    findPart(timeline, (part) => part.type === 'text' && part.messageId === message.id) ??
    findPart(timeline, (part, item) => isStreamOf(part, item, message.turnId));
  if (place?.type === 'text') {
    // Agents can say something before their answer. That is part of the stream, but not of the message.
    const text = place.text.trimEnd().endsWith(message.body) ? place.text : message.body;
    return replacePart(timeline, place, { ...place, text, streaming: false, messageId: message.id });
  }
  return appendPart(timeline, message.turnId, {
    type: 'text',
    key: `text:${String(seq)}`,
    text: message.body,
    streaming: false,
    messageId: message.id,
  });
}

/** Images that are sent again in a session become new ones, so their IDs say nothing here. */
const isSame = (one: Outgoing, other: Outgoing) => describe(one) === describe(other);
const describe = ({ body, attachments }: Outgoing) =>
  JSON.stringify([body, attachments.map(({ name, bytes }) => [name, bytes])]);

function withUserMessage(timeline: Timeline, message: Message): Timeline {
  const { id, body, attachments = [], turnId, about } = message;
  if (timeline.items.some((item) => item.kind === 'user' && item.messageId === id)) return timeline;
  // Sent from this page: the answer to the request, which names the ID, has not arrived yet.
  // A failed one counts too, because only the answer may have been lost.
  const optimistic = timeline.items.find(
    (item) => item.kind === 'user' && item.messageId === null && isSame(item, { body, attachments }),
  );
  if (optimistic) {
    return patchUser(timeline, optimistic.key, {
      ...{ attachments, about, turnId },
      ...{ delivery: 'sent', error: null, messageId: id },
    });
  }
  return insert(timeline, {
    kind: 'user',
    key: `message:${id}`,
    ...{ body, attachments, about, turnId },
    messageId: id,
    idempotencyKey: null,
    delivery: 'sent',
    error: null,
  });
}

function appendDelta(timeline: Timeline, turnId: string, text: string, seq: number): Timeline {
  const growing = findPart(timeline, (part, item) => isStreamOf(part, item, turnId));
  if (growing?.type === 'text') {
    return replacePart(timeline, growing, { ...growing, text: growing.text + text });
  }
  // The API separates what an agent says in between with blank lines. None are needed at the start.
  const visible = text.trimStart();
  if (visible === '') return timeline;
  return appendPart(timeline, turnId, {
    type: 'text',
    key: `text:${String(seq)}`,
    text: visible,
    streaming: true,
    messageId: null,
  });
}

// ---------------------------------------------------------------- Tools and approvals

function addTool(timeline: Timeline, event: Extract<SessionEvent, { type: 'tool.requested' }>): Timeline {
  const call: ToolPart = {
    type: 'tool',
    key: `tool:${event.turnId}:${event.callId}`,
    callId: event.callId,
    connector: event.connector,
    tool: event.tool,
    arguments: event.arguments,
    status: 'running',
    output: null,
    error: null,
    approval: null,
  };
  // The gateway can ask before the harness has reported the call that it asks about.
  const question = findPart(
    timeline,
    (part, item) =>
      part.type === 'approval' && item.turnId === event.turnId && isQuestionAbout(part.approval, call),
  );
  return question?.type === 'approval'
    ? replacePart(timeline, question, { ...call, approval: question.approval })
    : appendPart(timeline, event.turnId, call, event.activityId);
}

const sameArguments = (a: unknown, b: unknown) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

/**
 * Whether the gateway asks about this call. Its approvals do not have the ID that the harness gave
 * the call, so the name and the arguments have to tell.
 */
const isQuestionAbout = ({ source, connector, tool, arguments: args }: Approval, call: ToolPart) =>
  source === 'gateway' && isGatewayCall(call, { connector, tool }) && sameArguments(args, call.arguments);

function withApproval(timeline: Timeline, approval: Approval): Timeline {
  const known = findPart(timeline, (part) => approvalOf(part)?.id === approval.id);
  if (known?.type === 'tool' || known?.type === 'approval') {
    return replacePart(timeline, known, { ...known, approval });
  }

  const call = findPart(
    timeline,
    (part, item) =>
      part.type === 'tool' &&
      item.turnId === approval.turnId &&
      (part.callId === approval.callId ||
        (part.status === 'running' && part.approval === null && isQuestionAbout(approval, part))),
  );
  if (call?.type === 'tool') return replacePart(timeline, call, { ...call, approval });
  const { turnId, activityId, id } = approval;
  const question: ApprovalPart = { type: 'approval', key: `approval:${id}`, approval };
  const inside = appendPart(timeline, turnId, question, activityId);
  // A question has to be on the page, also when it is not known who asks.
  return inside === timeline ? appendPart(timeline, turnId, question) : inside;
}

// ---------------------------------------------------------------- Activities

export const findActivity = (
  timeline: Timeline,
  turnId: string | null,
  id: string,
): ActivityPart | undefined => {
  const found = findPart(
    timeline,
    (part, item) => part.type === 'activity' && item.turnId === turnId && part.activity.id === id,
  );
  return found?.type === 'activity' ? found : undefined;
};

/** Nothing that an agent did stays unfinished once the agent is. */
function endPart(part: AssistantPart): AssistantPart {
  const expired = <T extends Approval | null>(approval: T): T =>
    approval?.status === 'pending' ? { ...approval, status: 'expired' } : approval;
  if (part.type === 'text') return settled(part);
  if (part.type === 'approval') {
    const approval = expired(part.approval);
    return approval === part.approval ? part : { ...part, approval };
  }
  if (part.type === 'tool' && part.status === 'running') {
    return { ...part, status: 'stopped', approval: expired(part.approval) };
  }
  return part;
}

/** Takes over what an activity is now, and shows it where it was started. */
function withActivity(timeline: Timeline, activity: Activity): Timeline {
  const { turnId, id, status, callId, parentId } = activity;
  const known = timeline.activities.findIndex((other) => other.id === id && other.turnId === turnId);
  const next: Timeline = {
    ...timeline,
    activities: known === -1 ? [...timeline.activities, activity] : timeline.activities.with(known, activity),
  };
  const shown = findActivity(next, turnId, id);
  if (shown) {
    // What it started itself has an end of its own.
    const parts = status === 'running' ? shown.parts : shown.parts.map(endPart);
    return replacePart(next, shown, { ...shown, activity, parts });
  }
  const card: ActivityPart = {
    type: 'activity',
    key: activityKey(activity),
    activity,
    parts: [],
    output: null,
  };
  const call = findPart(
    next,
    (part, item) => part.type === 'tool' && item.turnId === turnId && part.callId === callId,
  );
  if (call) return replacePart(next, call, card);
  const inside = parentId === null ? next : appendPart(next, turnId, card, parentId);
  return inside === next ? appendPart(next, turnId, card) : inside;
}

// ---------------------------------------------------------------- Turns

function withTurn(
  timeline: Timeline,
  id: string,
  status: TurnStatus,
  { onlyNew = false }: { onlyNew?: boolean } = {},
): Timeline {
  const known = timeline.turns.find((turn) => turn.id === id);
  if (!known) return { ...timeline, turns: [...timeline.turns, { id, status }] };
  if (onlyNew || known.status === status) return timeline;
  return { ...timeline, turns: timeline.turns.map((turn) => (turn.id === id ? { ...turn, status } : turn)) };
}

const patchTurn = (timeline: Timeline, id: string, change: Omit<Turn, 'id' | 'status'>): Timeline =>
  Object.keys(change).length === 0
    ? timeline
    : { ...timeline, turns: timeline.turns.map((turn) => (turn.id === id ? { ...turn, ...change } : turn)) };

/** The next message wants something else than the turn that runs was started with. */
function outdated(timeline: Timeline): Timeline {
  const turn = activeTurn(timeline);
  return turn ? patchTurn(timeline, turn.id, { outdated: true }) : timeline;
}

/** Nothing of a turn stays unfinished once the turn is over. */
function endTurn(timeline: Timeline, id: string, status: TurnStatus, cost?: TurnCost): Timeline {
  const ended = patchParts(timeline, (part, item) => {
    if (item.turnId !== id) return part;
    return endPart(part);
  });
  const over = withTurn(stopClones(ended, id), id, status);
  const wasWaiting = over.turns.some((turn) => turn.id === id && turn.waiting);
  const next = wasWaiting ? patchTurn(over, id, { waiting: false }) : over;
  return cost ? patchTurn(next, id, { cost }) : next;
}

// ---------------------------------------------------------------- Machine

const PHASES: Record<MachineView['status'], MachinePhase | null> = {
  requested: 'start',
  provisioning: 'start',
  booting: 'start',
  running: null,
  pausing: 'pause',
  paused: 'pause',
  resuming: 'resume',
  destroying: 'end',
  destroyed: 'end',
  failed: 'end',
};

const UNDER_WAY: readonly MachineView['status'][] = [
  ...(['requested', 'provisioning', 'booting', 'resuming'] as const),
  ...(['pausing', 'destroying'] as const),
];
/** On its way from one state to another. */
export const isUnderWay = ({ status }: Pick<MachineView, 'status'>) => UNDER_WAY.includes(status);

/** Takes over the machine and tells in the timeline what happened to it. */
function withMachine(timeline: Timeline, machine: MachineView, seq: number): Timeline {
  const before = timeline.machine;
  // Late news about a machine that has already been replaced.
  if (before && machine.generation < before.generation) return timeline;
  const session = timeline.session && { ...timeline.session, machine };
  const all = { ...timeline, session, machine };
  const goesOn =
    machine.status === 'running' && (before?.generation ?? machine.generation) === machine.generation;
  const next = goesOn ? all : stopClones(all);
  if (before?.generation === machine.generation && before.status === machine.status) return next;

  const phase = PHASES[machine.status];
  const isReplacement = before
    ? machine.generation > before.generation
    : // Its predecessor may be among events that are not loaded.
      machine.generation > 1 && phase === 'start';
  const withDivider = isReplacement
    ? addNotice(next, `new_machine:${String(seq)}`, { type: 'new_machine', generation: machine.generation })
    : next;

  // The steps of one phase share a notice, which shows the latest of them. A step that never got to its end
  // gives its place to what came instead, so that nothing goes on forever above the reason why it did not.
  const current = withDivider.items.findLast(isMachineNotice);
  const sameMachine = current?.notice.machine.generation === machine.generation;
  if (current && sameMachine) {
    // Running ends a start or a waking, and after a pause it is news.
    const latest = phase ?? (current.notice.phase === 'pause' ? 'resume' : current.notice.phase);
    if (latest === current.notice.phase || isUnderWay(current.notice.machine)) {
      return patchNotice(withDivider, current.key, { type: 'machine', phase: latest, machine });
    }
  }
  if (phase === null) {
    // Running from the start is what everyone expects; running after a pause is news.
    if (!sameMachine) return withDivider;
    return addMachineNotice(withDivider, 'resume', machine, seq);
  }
  return addMachineNotice(withDivider, phase, machine, seq);
}

type MachineNoticeItem = NoticeItem & { notice: Extract<Notice, { type: 'machine' }> };
const isMachineNotice = (item: TimelineItem): item is MachineNoticeItem =>
  item.kind === 'notice' && item.notice.type === 'machine';

const addMachineNotice = (timeline: Timeline, phase: MachinePhase, machine: MachineView, seq: number) =>
  addNotice(timeline, `machine:${String(seq)}`, { type: 'machine', phase, machine });

// ---------------------------------------------------------------- Repository

type RepositoryStatus = Extract<StoredSessionEvent, { type: 'repository.status' }>;

const withRepositoryOf = (timeline: Timeline, repository: SessionRepository, seq: number): Timeline => ({
  ...timeline,
  repositorySeq: seq,
  session: timeline.session && withRepositoryIn(timeline.session, repository),
});

/** Puts it in the place of what was known of it. Older events name no ID. */
function withRepositoryIn(session: Session, repository: SessionRepository): Session {
  const known = repositoriesOf(session);
  const at = known.findIndex(({ id, host, fullName }) =>
    id !== undefined && repository.id !== undefined
      ? id === repository.id
      : host === repository.host && fullName === repository.fullName,
  );
  const repositories = at < 0 ? [...known, repository] : known.with(at, repository);
  return { ...session, repository: repositories[0] ?? null, repositories };
}

function withoutRepository(timeline: Timeline, { id }: SessionRepository): Timeline {
  if (!timeline.session) return timeline;
  const repositories = repositoriesOf(timeline.session).filter((one) => one.id !== id);
  return { ...timeline, session: { ...timeline.session, repository: repositories[0] ?? null, repositories } };
}

function withRepository(timeline: Timeline, event: RepositoryStatus, seq: number): Timeline {
  const { change, repository, turnId, replaced, seconds, missingRef } = event;
  const next = withRepositoryOf(timeline, repository, seq);
  // The header says where the agent is now.
  if (change === 'moved') return next;
  const notice: Notice = {
    type: 'repository',
    state: change,
    repository,
    problem: repository.problem,
    replaced,
    progress: null,
    seconds: seconds ?? null,
    missingRef: missingRef ?? null,
  };
  const start = `${clonesOf(turnId)}${repository.fullName}`;
  if (turnId !== null) return patchNotice(next, start, notice);
  // Between turns it can be tried more than once. What comes after a start belongs to the last one.
  const begun = next.items.findLast(({ key }) => key.startsWith(`${start}:`));
  const isNew = change === 'cloning' || !begun;
  return patchNotice(next, isNew ? `${start}:${String(seq)}` : begun.key, notice);
}

type RepositoryNotice = Extract<Notice, { type: 'repository' }>;

/** The notice of the clone of this repository that goes on now. */
export function cloneOf(
  timeline: Timeline,
  repositoryId: string | undefined,
): { key: string; notice: RepositoryNotice } | undefined {
  for (const item of timeline.items.toReversed()) {
    if (item.kind !== 'notice' || item.notice.type !== 'repository') continue;
    const { key, notice } = item;
    if (notice.state === 'cloning' && notice.repository.id === repositoryId) return { key, notice };
  }
  return undefined;
}

/** How the keys of what a turn cloned begin. Null: between turns. */
const clonesOf = (turnId: string | null) => `repository:${turnId ?? 'alone'}:`;

/** A clone that never said how it ended was stopped together with its turn, or, without one, with the machine. */
function stopClones(timeline: Timeline, turnId?: string): Timeline {
  let next = timeline;
  for (const { key, ...item } of timeline.items) {
    if (item.kind !== 'notice' || (turnId !== undefined && !key.startsWith(clonesOf(turnId)))) continue;
    const { notice } = item;
    if (notice.type !== 'repository' || notice.state !== 'cloning') continue;
    next = patchNotice(next, key, { ...notice, state: 'stopped' });
  }
  return next;
}

function patchNotice(timeline: Timeline, key: string, notice: Notice): Timeline {
  if (!timeline.items.some((item) => item.key === key)) return addNotice(timeline, key, notice);
  const items = timeline.items.map((item): TimelineItem =>
    item.key === key ? { kind: 'notice', key, notice } : item,
  );
  return { ...timeline, items };
}

// ---------------------------------------------------------------- Items

/** Messages that are not delivered yet stay last: the server has not given them a place. */
function insert(timeline: Timeline, item: TimelineItem): Timeline {
  if (timeline.items.some(({ key }) => key === item.key)) return timeline;
  const end = timeline.items.findLastIndex(isDelivered) + 1;
  return { ...timeline, items: timeline.items.toSpliced(end, 0, item) };
}

const addNotice = (timeline: Timeline, key: string, notice: Notice) =>
  insert(timeline, { kind: 'notice', key, notice });

/** Text does not grow any more once something follows it. */
const settled = (part: AssistantPart): AssistantPart =>
  part.type === 'text' && part.streaming ? { ...part, streaming: false } : part;

/** At the end of what the agent said and did, or inside the activity that it belongs to. */
function appendPart(
  timeline: Timeline,
  turnId: string | null,
  part: AssistantPart,
  activityId?: string,
): Timeline {
  if (findPart(timeline, ({ key }) => key === part.key)) return timeline;
  if (activityId !== undefined) {
    const shown = findActivity(timeline, turnId, activityId);
    if (shown) return replacePart(timeline, shown, { ...shown, parts: [...shown.parts, part] });
    // It started before the events at hand, so it is shown from here on.
    const known = timeline.activities.find(
      ({ id, ...other }) => id === activityId && other.turnId === turnId,
    );
    // One that nobody knows ended long ago. Its card comes with the earlier events.
    return known ? appendPart(withActivity(timeline, known), turnId, part, activityId) : timeline;
  }
  const last = timeline.items.findLast(isDelivered);
  if (last?.kind === 'assistant' && last.turnId === turnId) {
    return {
      ...timeline,
      items: timeline.items.map((item) =>
        item === last ? { ...last, parts: [...last.parts.map(settled), part] } : item,
      ),
    };
  }
  return insert(timeline, { kind: 'assistant', key: `assistant:${part.key}`, turnId, parts: [part] });
}

function patchAll(
  parts: readonly AssistantPart[],
  patch: (part: AssistantPart) => AssistantPart,
): readonly AssistantPart[] {
  const next = parts.map((part) => {
    const patched = patch(part);
    // What replaces an activity has its parts already.
    if (patched !== part || patched.type !== 'activity') return patched;
    const inside = patchAll(patched.parts, patch);
    return inside === patched.parts ? patched : { ...patched, parts: inside };
  });
  return next.every((part, index) => part === parts[index]) ? parts : next;
}

/** Keeps the identity of everything that does not change, so only changed messages render again. */
function patchParts(
  timeline: Timeline,
  patch: (part: AssistantPart, item: AssistantItem) => AssistantPart,
): Timeline {
  const items = timeline.items.map((item) => {
    if (item.kind !== 'assistant') return item;
    const parts = patchAll(item.parts, (part) => patch(part, item));
    return parts === item.parts ? item : { ...item, parts };
  });
  return items.every((item, index) => item === timeline.items[index]) ? timeline : { ...timeline, items };
}

const replacePart = (timeline: Timeline, old: AssistantPart, next: AssistantPart) =>
  patchParts(timeline, (part) => (part === old ? next : part));

function findPart(
  timeline: Timeline,
  matches: (part: AssistantPart, item: AssistantItem) => boolean,
): AssistantPart | undefined {
  const search = (parts: readonly AssistantPart[], item: AssistantItem): AssistantPart | undefined => {
    for (const part of parts) {
      if (matches(part, item)) return part;
      const inside = part.type === 'activity' ? search(part.parts, item) : undefined;
      if (inside) return inside;
    }
    return undefined;
  };
  for (const item of timeline.items) {
    const found = item.kind === 'assistant' ? search(item.parts, item) : undefined;
    if (found) return found;
  }
  return undefined;
}

const isStreamOf = (part: AssistantPart, item: AssistantItem, turnId: string | null) =>
  part.type === 'text' && part.streaming && item.turnId === turnId;

/** Where the agent's memory begins, in the items. -1: it knows all of them. */
export const lastCleared = ({ items }: Pick<Timeline, 'items'>): number =>
  items.findLastIndex((item) => item.kind === 'notice' && item.notice.type === 'cleared');
