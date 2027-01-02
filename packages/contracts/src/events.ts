import { z } from 'zod';
import {
  Activity,
  ActivityHarnessEvent,
  ActivityId,
  ActivityProgress,
  ACTIVITY_OUTPUT_CHARS,
} from './activities.ts';
import { ListeningPort, MachineBrowser } from './access.ts';
import { ResourceRef, UnavailableCode } from './availability.ts';
import { Id, Timestamp } from './common.ts';
import { Compaction } from './compaction.ts';
import {
  CloneProgress,
  PullRequestState,
  RepositoryChangeCounts,
  RepositoryCommit,
  SessionRepository,
} from './git.ts';
import { ModelChoice, TurnChoice } from './models.ts';
import { ConnectorsReported } from './harness-connectors.ts';
import { MachineServer, ServersReported } from './machine-servers.ts';
import { AgentQuestions } from './questions.ts';
import { PermissionMode } from './modes.ts';
import {
  Approval,
  InterruptReason,
  MachineView,
  Message,
  Session,
  SessionProvider,
  TurnStatus,
} from './session.ts';
import { Artifact } from './workspace.ts';
import { LimitHit, PlanLimits, TurnCost, TurnUsage } from './turn-usage.ts';
import { BudgetLevel, BudgetScope } from './usage.ts';

/** Why the gateway refused a call. `reason` of `connector.denied` says the same in a sentence. */
export const ConnectorDenialCode = z.enum([
  'unknown_tool',
  'not_granted',
  'connector_disabled',
  /** The connector runs a command, and this installation does not allow that. */
  'command_not_allowed',
  /** Never added, or removed since. */
  'credential_missing',
  /** Nobody signed in to the connector, or the sign-in ended and could not be renewed. */
  'sign_in_required',
  /** Stored, but it cannot be decrypted any more. */
  'credential_unreadable',
  'policy_denied',
  /** Denied by a rule that the user cannot loosen. */
  'policy_locked',
  /** The session is in the plan mode, and the connector does not say that the tool only reads. */
  'plan_mode',
  /** The connector did not list its tools; `reason` says what went wrong. */
  'upstream_error',
]);
export type ConnectorDenialCode = z.infer<typeof ConnectorDenialCode>;

/** The activity whose agent does this. Missing: the main agent. */
const byActivity = { activityId: ActivityId.optional() };

/** The name of a skill or a command, with the plugin that it is from: `plugin:name`. */
const UsedName = z.string().max(140);

/** The most of what a hook printed that is kept. */
export const HOOK_OUTPUT_CHARS = 4_000;
/** One run of a hook of a plugin (ADR 0047). */
export const HookRun = z.object({
  plugin: z.string().max(64),
  /** `SessionStart` and so on. */
  event: z.string().max(40),
  /** What it was asked about: a tool, usually. */
  subject: z.string().max(200).optional(),
  ok: z.boolean(),
  /** Null when it did not end by itself, or could not be started. */
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  output: z.string().max(HOOK_OUTPUT_CHARS),
  /** What came of it, in a sentence: that it refused a call, or wanted what no hook may do. */
  note: z.string().max(500).optional(),
});
export type HookRun = z.infer<typeof HookRun>;

/**
 * What a harness adapter emits for one turn. The runtime forwards these to the
 * control plane, which turns them into session events for the browser.
 */
export const HarnessEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session.started'), harnessSessionId: z.string() }),
  /** The model that really answers. Sent when it becomes known, and again if it changes. */
  z.object({ type: z.literal('model.reported'), model: z.string().min(1).max(200) }),
  /** What the CLI says about the limits of the plan. Sent again when it changes. */
  z.object({ type: z.literal('limits.reported'), limits: PlanLimits }),
  /**
   * What the turn used until now, all of it. Replaces the one before, and the `modelUsage` at the end
   * replaces it. Counts only for a turn that ends without that.
   */
  z.object({ type: z.literal('usage.reported'), modelUsage: TurnUsage }),
  z.object({ type: z.literal('message.delta'), text: z.string() }),
  z.object({ type: z.literal('message.completed'), text: z.string(), final: z.boolean() }),
  z.object({
    type: z.literal('tool.requested'),
    callId: z.string(),
    server: z.string(),
    tool: z.string(),
    args: z.unknown(),
    ...byActivity,
  }),
  z.object({
    type: z.literal('tool.completed'),
    callId: z.string(),
    ok: z.boolean(),
    text: z.string().optional(),
    error: z.string().optional(),
  }),
  /** The agent opened a skill, by the call that did it. Once for each skill of a turn. */
  z.object({ type: z.literal('skill.used'), skill: UsedName, callId: z.string(), ...byActivity }),
  /** The message was a command of a plugin, which the agent got the text of. */
  z.object({ type: z.literal('command.used'), command: UsedName }),
  z.object({ type: z.literal('hook.ran'), ...HookRun.shape }),
  /** The harness shortened what the main agent has of the conversation. */
  z.object({ type: z.literal('conversation.compacted'), ...Compaction.shape }),
  z.object({
    type: z.literal('approval.required'),
    approvalId: z.string(),
    callId: z.string(),
    server: z.string(),
    tool: z.string(),
    args: z.unknown(),
    /** It is no permission that is wanted, but answers. The call waits for them. */
    questions: AgentQuestions.optional(),
    ...byActivity,
  }),
  /** The agent asked and does not wait: whatever a person writes next is the answer. */
  z.object({
    type: z.literal('question.asked'),
    callId: z.string(),
    questions: AgentQuestions,
    ...byActivity,
  }),
  /** The harness has the message of a `turn.message`, and answers it in this turn. */
  z.object({ type: z.literal('message.taken'), messageId: Id }),
  ServersReported,
  ConnectorsReported,
  ...ActivityHarnessEvent.options,
  z.object({
    type: z.literal('turn.completed'),
    ok: z.boolean(),
    denied: z.array(z.string()),
    modelUsage: TurnUsage.optional(),
    /** Counts in the words of the harness, from a runtime of before `modelUsage`. */
    usage: z.record(z.string(), z.number()).optional(),
  }),
  z.object({
    type: z.literal('turn.failed'),
    error: z.string(),
    /** What it used until then. */
    modelUsage: TurnUsage.optional(),
    /** Set when a limit of the account ended it. */
    limit: LimitHit.optional(),
  }),
]);
export type HarnessEvent = z.infer<typeof HarnessEvent>;

const base = { v: z.literal(1) };
const turn = { ...base, turnId: Id };

/** Events that are kept: the durable record of a session. */
export const StoredSessionEvent = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('message.created'), message: Message }),
  z.object({ ...turn, type: z.literal('message.delta'), text: z.string() }),
  z.object({ ...turn, type: z.literal('message.completed'), message: Message }),
  z.object({
    ...turn,
    type: z.literal('tool.requested'),
    callId: z.string(),
    connector: z.string(),
    tool: z.string(),
    arguments: z.unknown(),
    ...byActivity,
  }),
  z.object({
    ...turn,
    type: z.literal('tool.completed'),
    callId: z.string(),
    ok: z.boolean(),
    text: z.string().optional(),
    error: z.string().optional(),
  }),
  /** The agent opened a skill of the session. */
  z.object({
    ...turn,
    type: z.literal('skill.used'),
    skill: UsedName,
    callId: z.string(),
    ...byActivity,
  }),
  /** The message was a command of a plugin. */
  z.object({ ...turn, type: z.literal('command.used'), command: UsedName }),
  /** A hook of a plugin ran on the machine. */
  z.object({ ...turn, type: z.literal('hook.ran'), ...HookRun.shape }),
  /** The agent goes on with a summary instead of the older part of the conversation. All messages stay. */
  z.object({ ...turn, type: z.literal('conversation.compacted'), ...Compaction.shape }),
  z.object({ ...turn, type: z.literal('approval.required'), approval: Approval }),
  z.object({ ...turn, type: z.literal('approval.resolved'), approval: Approval }),
  /** The agent asked and did not wait. The next message of a person is the answer. */
  z.object({
    ...turn,
    type: z.literal('question.asked'),
    callId: z.string(),
    questions: AgentQuestions,
    ...byActivity,
  }),
  /** An activity started, was asked to stop or ended. The whole of it, instead of what was known. */
  z.object({ ...turn, type: z.literal('activity.updated'), activity: Activity }),
  z.object({
    ...turn,
    type: z.literal('activity.message'),
    activityId: ActivityId,
    text: z.string(),
    /** Missing: the agent itself. */
    from: z.literal('person').optional(),
  }),
  /** The newest output of a command, instead of the one before. */
  z.object({
    ...turn,
    type: z.literal('activity.output'),
    activityId: ActivityId,
    tail: z.string().max(ACTIVITY_OUTPUT_CHARS),
  }),
  /** How far an agent is, instead of what was said before. */
  z.object({
    ...turn,
    type: z.literal('activity.progress'),
    activityId: ActivityId,
    ...ActivityProgress.shape,
    at: Timestamp,
  }),
  /** `waiting`: the main agent has answered, and something in the background still runs. */
  z.object({
    ...turn,
    type: z.literal('agent.state'),
    state: z.enum(['working', 'waiting']),
    /** It did not answer: a person stopped it, and nothing else. */
    stopped: z.boolean().optional(),
  }),
  /** A person wants this message, which waits for its own turn, to be read in the one that runs. */
  z.object({ ...turn, type: z.literal('turn.hurried') }),
  /** The message of this turn went to the agent while another turn ran, which has the answer. */
  z.object({ ...turn, type: z.literal('turn.joined'), into: Id }),
  /** With what it was started. Missing in older events. */
  z.object({ ...turn, type: z.literal('turn.started'), ...TurnChoice.partial().shape }),
  /** The model that the harness says it uses for the turn. The last one counts. */
  z.object({ ...turn, type: z.literal('turn.model'), reportedModel: z.string() }),
  /** The limits of the plan that the turn's account has, as its harness reports them. */
  z.object({ ...turn, type: z.literal('turn.limits'), limits: PlanLimits }),
  /** What the turn used until now. The last one counts, until the turn ends with its `cost`. */
  z.object({ ...turn, type: z.literal('turn.usage'), modelUsage: TurnUsage }),
  z.object({
    ...turn,
    type: z.literal('turn.completed'),
    denied: z.array(z.string()),
    /** Missing when the harness did not say, and in older events. */
    cost: TurnCost.optional(),
  }),
  z.object({
    ...turn,
    type: z.literal('turn.failed'),
    error: z.string(),
    cost: TurnCost.optional(),
    /** Set when a limit of the account ended it. */
    limit: LimitHit.optional(),
  }),
  z.object({
    ...turn,
    type: z.literal('turn.interrupted'),
    /** Missing in older events, and when the harness stopped by itself. */
    reason: InterruptReason.optional(),
    /** The main agent had nothing to do any more: no message is unanswered because of this. */
    backgroundOnly: z.literal(true).optional(),
    cost: TurnCost.optional(),
  }),
  /** After a turn that cost money: a budget is nearly or completely used. Once for each `level`. */
  z.object({
    ...turn,
    type: z.literal('budget.warning'),
    scope: BudgetScope,
    level: BudgetLevel.exclude(['ok']),
    /** How much of the budget is used. More than 100 when the last turns cost more than was left. */
    percent: z.number().int().min(0),
    resetsAt: Timestamp,
  }),
  z.object({ ...base, type: z.literal('machine.status'), machine: MachineView }),
  /** Something on the machine started or stopped waiting for connections. */
  z.object({
    ...base,
    type: z.literal('ports.changed'),
    /** All of them, as they are now. */
    listening: z.array(ListeningPort),
    /** Those that were not there before on this machine. */
    opened: z.array(ListeningPort),
  }),
  /** Something about the browser that a person and the agent share on the machine. */
  z.object({
    ...base,
    type: z.literal('browser.changed'),
    browser: MachineBrowser,
    /** What the conversation should say. Null: nothing new for people. */
    news: z.enum(['opened', 'asked']).nullable(),
  }),
  z.object({
    ...base,
    type: z.literal('connector.denied'),
    turnId: Id.nullable(),
    connector: z.string(),
    tool: z.string().nullable(),
    reason: z.string(),
    /** Missing in events stored before this field existed. */
    code: ConnectorDenialCode.optional(),
  }),
  /**
   * The turn started without something that the session has, or with it again. Once when it happens and
   * once when it is over, not for every turn.
   */
  z.object({
    ...turn,
    type: z.literal('resource.changed'),
    resource: ResourceRef,
    /** Null: it works again. `reason` goes after a colon, without a full stop. */
    problem: z.object({ code: UnavailableCode, reason: z.string() }).nullable(),
  }),
  /** The MCP servers that the harness has in its own configuration on this machine, when they changed. */
  z.object({
    ...turn,
    type: z.literal('servers.changed'),
    servers: z.array(MachineServer),
    /** Names of those that the conversation has not told about yet as they are now. */
    news: z.array(z.string()),
  }),
  /** What happens to a repository of the session. `repository` is how it is afterwards. */
  /** A person changed which repositories the session has while it was open. */
  z.object({ ...base, type: z.literal('repository.added'), repository: SessionRepository }),
  z.object({
    ...base,
    type: z.literal('repository.removed'),
    repository: SessionRepository,
    /** Whether the person asked for its files to be deleted too. */
    deleteFiles: z.boolean(),
  }),
  z.object({
    ...base,
    type: z.literal('repository.status'),
    /** Null: the machine cloned it between turns. */
    turnId: Id.nullable(),
    /** `moved`: the turn left another branch or commit checked out. */
    change: z.enum(['cloning', 'cloned', 'failed', 'moved']),
    repository: SessionRepository,
    /** Another machine had it before. What was not pushed from there is lost. */
    replaced: z.boolean(),
    /** Of a clone that worked. */
    seconds: z.number().nonnegative().optional(),
    /** Where the machine before was, which was never pushed. */
    missingRef: z.string().optional(),
  }),
  /** How far a clone is. Only the newest of each repository is kept. */
  z.object({
    ...base,
    type: z.literal('repository.progress'),
    /** Null: between turns. */
    turnId: Id.nullable(),
    repositoryId: Id,
    ...CloneProgress.shape,
  }),
  /** What the session changed in a repository, by the numbers. Ask for the report itself. */
  z.object({
    ...base,
    type: z.literal('repository.changes'),
    /** Null: somebody asked for it between turns. */
    turnId: Id.nullable(),
    /** Missing in events of before a session could have several. */
    repositoryId: Id.optional(),
    counts: RepositoryChangeCounts,
  }),
  /** The next three were asked for by a person, not by the agent. `repository` is how it is afterwards. */
  z.object({
    ...base,
    type: z.literal('repository.committed'),
    commit: RepositoryCommit,
    repository: SessionRepository,
  }),
  z.object({
    ...base,
    type: z.literal('repository.pushed'),
    branch: z.string(),
    commits: z.number().int().nonnegative(),
    repository: SessionRepository,
  }),
  /** A pull request was opened, or its state changed. */
  z.object({
    ...base,
    type: z.literal('repository.pull_request'),
    /** Null when it is new here. */
    before: PullRequestState.nullable(),
    repository: SessionRepository,
  }),
  /** The control plane has a copy of a file that the session produced, or a newer one. */
  z.object({
    ...base,
    type: z.literal('artifact.saved'),
    /** Null: it was kept between turns. */
    turnId: Id.nullable(),
    artifact: Artifact,
  }),
  /** The next turns use another model or effort. */
  z.object({
    ...base,
    type: z.literal('session.model_changed'),
    ...ModelChoice.shape,
    previous: ModelChoice,
    /** `not_allowed`: the settings do not allow the earlier choice any more. */
    reason: z.enum(['user', 'not_allowed']),
  }),
  /** The next turns run in another permission mode. Null: the default. */
  z.object({
    ...base,
    type: z.literal('session.mode_changed'),
    permissionMode: PermissionMode.nullable(),
    previous: PermissionMode.nullable(),
    /** `not_allowed`: the settings do not allow the earlier choice any more. */
    reason: z.enum(['user', 'not_allowed']),
  }),
  /** The next machine comes from another provider profile. Files of the last one were not copied. */
  z.object({ ...base, type: z.literal('session.moved'), from: SessionProvider, to: SessionProvider }),
  /**
   * The agent starts over with the next message and knows nothing of what was said until here. The machine
   * and everything on it stay. The messages stay in the history.
   */
  z.object({
    ...base,
    type: z.literal('session.cleared'),
    /** `seq` of the last message that it does not know any more. */
    throughSeq: z.number().int().positive(),
  }),
  z.object({ ...base, type: z.literal('session.updated'), session: Session }),
]);
export type StoredSessionEvent = z.infer<typeof StoredSessionEvent>;

/** A stored event with its place in the session. Over SSE, `seq` is the `id`. */
export const SessionEventEnvelope = z.object({
  seq: z.number().int().positive(),
  at: Timestamp,
  event: StoredSessionEvent,
});
export type SessionEventEnvelope = z.infer<typeof SessionEventEnvelope>;

/**
 * Where a stream without `Last-Event-ID` starts. Its SSE `id` is the last event it covers, so the
 * next event on the stream continues exactly after it.
 */
export const SessionSnapshot = z.object({
  ...base,
  type: z.literal('snapshot'),
  session: Session,
  /**
   * The newest part of the session's events, oldest first, with streamed text folded (see
   * `foldEvents`). Applying them like live events rebuilds what a client that was there shows.
   */
  timeline: z.array(SessionEventEnvelope),
  /** Older events exist: ask for those before the first item of `timeline`. */
  hasMore: z.boolean(),
  /** The messages in `timeline`, for clients that only need the conversation. */
  messages: z.array(Message),
  pendingApprovals: z.array(Approval),
  /** Everything that runs, and what ended last. Their first events may be older than `timeline`. */
  activities: z.array(Activity).default([]),
  activeTurn: z
    .object({
      id: Id,
      status: TurnStatus,
      /** The main agent has answered, and something in the background still runs. */
      waiting: z.boolean().optional(),
    })
    .nullable(),
});
export type SessionSnapshot = z.infer<typeof SessionSnapshot>;

/** Events on a session's stream. Clients must ignore types they do not know. */
export const SessionEvent = z.discriminatedUnion('type', [SessionSnapshot, ...StoredSessionEvent.options]);
export type SessionEvent = z.infer<typeof SessionEvent>;
export type SessionEventType = SessionEvent['type'];
