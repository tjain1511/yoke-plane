import { z } from 'zod';
import { MachineBrowser } from './access.ts';
import { ActivityId } from './activities.ts';
import { Attachment, AttachmentIds } from './attachments.ts';
import { ComputeKind, ConnectorIds, HarnessKind, Id, PageQuery, Timestamp, UserRef } from './common.ts';
import { SessionRepository, SessionRepositoryInput, SessionRepositoryInputs } from './git.ts';
import { TurnChange, TurnChoice } from './models.ts';
import { SecretBindingIds } from './secret-sources.ts';
import { PluginIds } from './plugins.ts';
import { AgentAnswers, AgentQuestions } from './questions.ts';
import { SkillIds } from './skills.ts';
import { ResolvedSetting, SETTING_VALUES, SettingKey } from './settings.ts';

export const SessionStatus = z.enum(['open', 'archived']);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const MachineStatus = z.enum([
  'requested',
  'provisioning',
  'booting',
  'running',
  'pausing',
  'paused',
  'resuming',
  'destroying',
  'destroyed',
  'failed',
]);
export type MachineStatus = z.infer<typeof MachineStatus>;

export const TurnStatus = z.enum([
  'queued',
  'dispatched',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'interrupted',
  'cancelled',
  /** Its message went to the agent while another turn ran, which has the answer. */
  'joined',
]);
export type TurnStatus = z.infer<typeof TurnStatus>;

/**
 * Why the platform ended a machine or a turn. `MachineView.failure` and the `error` of `turn.failed`
 * hold one of these when the platform decided, and free text from the harness otherwise.
 */
export const EndReason = z.enum([
  'user_ended',
  /** The session's owner was removed from the organization. */
  'user_removed',
  /** The machine reached its maximum lifetime. `machine_expired` is the same, said of a turn. */
  'expired',
  'machine_expired',
  /** Idle, and the provider cannot pause. */
  'idle_no_pause',
  'pause_failed',
  /** The provider no longer has the machine, or nothing runs in it. */
  'machine_lost',
  /** The machine exists, but its runtime went silent. */
  'runtime_lost',
  'boot_timeout',
  'provision_failed',
]);
export type EndReason = z.infer<typeof EndReason>;

/** Why a turn was interrupted: `user` when somebody stopped it, else what the platform did. */
export const InterruptReason = z.enum(['user', ...EndReason.options]);
export type InterruptReason = z.infer<typeof InterruptReason>;

/** How large a machine is, as its provider gave it. */
export const MachineSize = z.object({
  /** Processors that the machine sees. */
  vcpus: z.number().positive(),
  memoryMib: z.number().int().positive(),
  /** Null when the provider does not say. */
  diskMib: z.number().int().positive().nullable(),
  /** The part that is always there, where the rest is only there when the provider has room. */
  guaranteed: z.object({ vcpus: z.number().positive(), memoryMib: z.number().int().positive() }).optional(),
});
export type MachineSize = z.infer<typeof MachineSize>;

/** The machine currently (or most recently) attached to a session. */
export const MachineView = z.object({
  generation: z.number().int().positive(),
  status: MachineStatus,
  createdAt: Timestamp.nullable(),
  lifetimeDeadlineAt: Timestamp.nullable(),
  idleDeadlineAt: Timestamp.nullable(),
  working: z.boolean(),
  /** True when the next lifecycle step destroys work that only exists on this machine. */
  willLoseWork: z.boolean(),
  /** An `EndReason` when the platform gave the machine up. */
  failure: z.string().nullable(),
  /** Missing: none that a person and the agent share, as far as is known. */
  browser: MachineBrowser.optional(),
  /** Missing until the machine exists, and when its provider does not say. */
  size: MachineSize.optional(),
});
export type MachineView = z.infer<typeof MachineView>;

export const EffectiveSessionSettings = z.object({
  idleTimeoutSeconds: z.number().int().positive(),
  maxLifetimeSeconds: z.number().int().positive(),
  /** Which scope each value came from, keyed by setting name. */
  sources: z.record(z.string(), z.string()),
  /** Every setting that was fixed when the session was created, and what decided it. */
  settings: z.partialRecord(SettingKey, ResolvedSetting).optional(),
});
export type EffectiveSessionSettings = z.infer<typeof EffectiveSessionSettings>;
/** What a session created now would get, in this project. */
export const SessionDefaultsQuery = z.object({ projectId: Id.optional() });
export const SessionDefaults = EffectiveSessionSettings.extend({
  provider: z.object({
    /** Sessions may use no other profile. Empty: every enabled one. */
    allowedProfileIds: z.array(Id),
    /** The profile of a session that names none. Null: it has to name one, or none fits. */
    defaultProfileIds: z.partialRecord(HarnessKind, Id.nullable()),
  }),
});
export type SessionDefaults = z.infer<typeof SessionDefaults>;

/** The provider profile a session's machines come from. */
export const SessionProvider = z.object({
  id: Id,
  kind: ComputeKind,
  name: z.string(),
  /** Its machines can be paused with their files. Missing when nobody knows, and in older events. */
  canPause: z.boolean().optional(),
});
export type SessionProvider = z.infer<typeof SessionProvider>;

export const Session = z.object({
  id: Id,
  projectId: Id,
  ownerUserId: Id,
  title: z.string(),
  harness: HarnessKind,
  /** The login its turns use. Null when the harness needs none. */
  harnessAccountId: Id.nullable().optional(),
  /** The pool that login came from. */
  harnessAccountPoolId: Id.nullable().optional(),
  /** Missing in events stored before this field existed. */
  provider: SessionProvider.optional(),
  /** What its next turns use. Null, or missing in older events: the default that applies then. */
  ...TurnChoice.partial().shape,
  status: SessionStatus,
  /** The first of `repositories`. Null, or missing in older events: it works in an empty directory. */
  repository: SessionRepository.nullable().optional(),
  /** All of them, side by side on its machine. The agent starts in the first. Missing in older events. */
  repositories: z.array(SessionRepository).optional(),
  machine: MachineView.nullable(),
  effective: EffectiveSessionSettings,
  lastActivityAt: Timestamp,
  createdAt: Timestamp,
});
export type Session = z.infer<typeof Session>;

/**
 * What goes on in the conversation of a session, whatever its machine does: a machine can run while nobody
 * asks for anything, and a message can wait for a machine that sleeps.
 */
export const SessionState = z.enum([
  /** The agent has a turn. */
  'working',
  /** A tool call waits for the owner of the session. */
  'awaiting_approval',
  /** A message waits for its turn, or for the machine. */
  'queued',
  /** The agent has answered, and something that it started goes on. */
  'background',
  /** Nothing goes on. */
  'idle',
  /** Nothing goes on, and the last turn failed. */
  'failed',
  'archived',
]);
export type SessionState = z.infer<typeof SessionState>;

/** `turn` is the one at work, else the next one that waits, else the last one. */
export function sessionState(
  status: SessionStatus,
  turn: { status: TurnStatus; waiting?: boolean | undefined } | null,
  awaitingApproval: boolean,
): SessionState {
  if (status === 'archived') return 'archived';
  if (awaitingApproval) return 'awaiting_approval';
  switch (turn?.status) {
    case 'awaiting_approval':
    case 'queued':
    case 'failed':
      return turn.status;
    case 'dispatched':
    case 'running':
      return turn.waiting ? 'background' : 'working';
    default:
      return 'idle';
  }
}

export const SessionListItem = Session.extend({
  /** Null when they are no longer a member of the organization. */
  owner: UserRef.nullable(),
  /** Whether the caller keeps it at the top of their list. */
  pinned: z.boolean(),
  /** An answer arrived since the caller last had it open. Never for one that they did not open yet. */
  unread: z.boolean(),
  /** A tool call waits for the owner of the session. */
  awaitingApproval: z.boolean(),
  state: SessionState,
  /** Why the last turn failed, when `state` is `failed`: an `EndReason`, or the words of the harness. */
  turnFailure: z.string().nullable(),
});
export type SessionListItem = z.infer<typeof SessionListItem>;

export const CreateSession = z.object({
  projectId: Id,
  harness: HarnessKind,
  /** When left out: the default of the settings, else the only profile that fits. Refused when several do. */
  providerProfileId: Id.optional(),
  /** When left out: the user's own account for the harness, else the organization's. */
  harnessAccountId: Id.optional(),
  /** Takes the next free account of a pool instead. Never falls back to any other account. */
  harnessAccountPoolId: Id.optional(),
  /** Connectors its agent may use. They can be changed later. */
  connectorIds: ConnectorIds.optional(),
  /** Skills its agent gets. When left out: those that are on by default. They can be changed later. */
  skillIds: SkillIds.optional(),
  /** The same for plugins. */
  pluginIds: PluginIds.optional(),
  /** Optional secret bindings for its turns. They can be changed later. */
  secretBindingIds: SecretBindingIds.optional(),
  /** Those that every session of the project gets, and this one goes without. */
  leftOutSecretBindingIds: SecretBindingIds.optional(),
  /** Cloned into its machine before the first turn, where the agent then works. Short for one of the next. */
  repository: SessionRepositoryInput.optional(),
  /** Cloned side by side. The agent starts in the first. Not together with `repository`. */
  repositories: SessionRepositoryInputs.optional(),
  title: z.string().min(1).max(200).optional(),
  firstMessage: z.string().min(1).max(100_000).optional(),
  /** Images of the first message, which then may have no text. */
  attachmentIds: AttachmentIds.optional(),
  /** Limits for this session only. Refused when a lock or a cap is in the way. */
  idleTimeoutSeconds: SETTING_VALUES['session.idleTimeoutSeconds'].optional(),
  maxLifetimeSeconds: SETTING_VALUES['session.maxLifetimeSeconds'].optional(),
  ...TurnChange.shape,
});
export type CreateSession = z.infer<typeof CreateSession>;

export const UpdateSession = z.object({
  title: z.string().min(1).max(200).optional(),
  status: SessionStatus.optional(),
  /** From the next turn on. A running one keeps what it started with. */
  ...TurnChange.shape,
});
export type UpdateSession = z.infer<typeof UpdateSession>;

/** Deletes sessions for good, with their machines and everything that was said and made in them. */
export const DeleteSessions = z.object({ sessionIds: z.array(Id).min(1).max(200) });
export type DeleteSessions = z.infer<typeof DeleteSessions>;

/**
 * What came of it. Each session is for itself. Those in `deleting` are gone for everybody now, and their
 * machines and content follow. Asking again for one that is deleted changes nothing and says the same.
 */
export const SessionsDeleting = z.object({
  deleting: z.array(Id),
  refused: z.array(z.object({ sessionId: Id, code: z.enum(['not_found', 'forbidden']) })),
});
export type SessionsDeleting = z.infer<typeof SessionsDeleting>;

/** `owner=all` needs the `session.read_all` permission. */
export const SessionDeletionsQuery = z.object({ owner: z.enum(['me', 'all']).default('me') });

/** Deletions that are not done: a machine is there until its provider shows nothing of it any more. */
export const SessionDeletions = z.object({
  deleting: z.number().int().nonnegative(),
  /** Of those, how many wait for unusually long. They are tried until it works. */
  delayed: z.number().int().nonnegative(),
});
export type SessionDeletions = z.infer<typeof SessionDeletions>;

/**
 * Continues a session at another provider profile. Only the conversation goes along: its machine is
 * destroyed with all files on it, and the next message starts one at the new provider.
 */
export const MoveSession = z.object({ providerProfileId: Id });
export type MoveSession = z.infer<typeof MoveSession>;

/**
 * Makes the machine of a session run without a message. One that is paused wakes up with its files. Where
 * there is none to wake, the request is refused with `machine_gone`, unless `startNew` says that an empty
 * one is fine. `startNew` never replaces a machine that can still be woken.
 */
export const WakeMachine = z.object({ startNew: z.boolean().default(false) });
export type WakeMachine = z.infer<typeof WakeMachine>;

/** What came of clearing a conversation. Not `cleared`: nothing was said since it began or was last cleared. */
export const ConversationCleared = z.object({ cleared: z.boolean() });
export type ConversationCleared = z.infer<typeof ConversationCleared>;

/** `owner=all` needs the `session.read_all` permission. */
export const SessionListQuery = PageQuery.extend({
  owner: z.enum(['me', 'all']).default('me'),
  projectId: Id.optional(),
  status: SessionStatus.optional(),
  /** Words of the title, in any case. */
  search: z.string().trim().min(1).max(200).optional(),
  /** Only what the caller pinned, or everything else. Left out: both, by activity alone. */
  pinned: z.enum(['only', 'without']).optional(),
});
export type SessionListQuery = z.infer<typeof SessionListQuery>;

/** Events of a session older than `before`, in the form of `SessionSnapshot.timeline`. */
export const TimelineQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type TimelineQuery = z.infer<typeof TimelineQuery>;

/** Also the answer to an interrupt request. A running turn ends later; its closing event says so. */
export const TurnView = z.object({
  id: Id,
  status: TurnStatus,
  /** What it was started with. Null: the harness decided, or nobody recorded it yet. */
  ...TurnChoice.shape,
  /** The model that the harness says it used. */
  reportedModel: z.string().nullable(),
  /** Set when it is `joined`: the turn to look at instead. */
  joinedTurnId: Id.optional(),
});
export type TurnView = z.infer<typeof TurnView>;

/** Left out: everything that the turn has started ends with it. */
export const InterruptTurn = z.object({
  /** Stops the main agent only. Refused where the harness cannot do that. */
  keepBackground: z.boolean().default(false),
});
export type InterruptTurn = z.infer<typeof InterruptTurn>;

/** A subagent or a command that a message is about. The agent gets what is known of it. */
export const MessageAbout = z.object({
  turnId: Id,
  activityId: ActivityId,
  /** As people know it. The control plane fills it in. */
  title: z.string().max(200).optional(),
});
export type MessageAbout = z.infer<typeof MessageAbout>;

export const MessageRole = z.enum(['user', 'assistant', 'system']);
export const Message = z.object({
  id: Id,
  seq: z.number().int().positive(),
  role: MessageRole,
  body: z.string(),
  turnId: Id.nullable(),
  createdAt: Timestamp,
  /** Missing when it has none. */
  attachments: z.array(Attachment).optional(),
  about: MessageAbout.optional(),
});
export type Message = z.infer<typeof Message>;

export const PostMessage = z
  .object({
    /** Only empty when there are images. */
    body: z.string().max(100_000),
    attachmentIds: AttachmentIds.optional(),
    about: MessageAbout.omit({ title: true }).optional(),
    /**
     * The agent reads it in the turn that runs, after its step, and not only once it is done: for the answer to
     * a question of the agent, which may be all that it waits for. Without effect when nothing runs, or with
     * another model, effort or mode.
     */
    sendNow: z.boolean().optional(),
    /** Changes the choice of the session, from this message on. */
    ...TurnChange.shape,
  })
  .refine(({ body, attachmentIds = [] }) => body !== '' || attachmentIds.length > 0, {
    path: ['body'],
    error: 'must not be empty without an image',
  });
export type PostMessage = z.infer<typeof PostMessage>;
export const PostMessageAccepted = z.object({ messageId: Id, turnId: Id });
export type PostMessageAccepted = z.infer<typeof PostMessageAccepted>;

export const ApprovalStatus = z.enum(['pending', 'allowed', 'denied', 'expired']);
export const ApprovalSource = z.enum(['harness', 'gateway']);
export const Approval = z.object({
  id: Id,
  turnId: Id,
  source: ApprovalSource,
  /** The tool call that waits for the answer: `callId` of its `tool.requested`. */
  callId: z.string(),
  /** The activity whose agent asks. Missing: the main agent, or it is not known, as for the gateway. */
  activityId: ActivityId.optional(),
  /** Connector or harness-native tool group, e.g. "github" or "shell". */
  connector: z.string(),
  tool: z.string(),
  arguments: z.unknown(),
  /** The agent wants answers and no permission: `allow` needs them, `deny` is to go on without. */
  questions: AgentQuestions.optional(),
  /** What a person answered. */
  answers: AgentAnswers.optional(),
  status: ApprovalStatus,
  expiresAt: Timestamp,
  answeredAt: Timestamp.nullable(),
  /** The answer may be remembered, see `AnswerApproval`. Missing: for this call only. */
  rememberable: z.boolean().optional(),
});
export type Approval = z.infer<typeof Approval>;
/**
 * How long "allow" counts for the tool of a connector. `session`: until the session ends or the rule of the
 * tool changes. `always`: it becomes the person's own rule for the tool, in every session.
 */
export const RememberAnswer = z.enum(['session', 'always']);
export type RememberAnswer = z.infer<typeof RememberAnswer>;
export const AnswerApproval = z
  .object({
    decision: z.enum(['allow', 'deny']),
    /** Only with `allow`, for an approval that is `rememberable`. When left out: this call only. */
    remember: RememberAnswer.optional(),
    /** Only for one with `questions`, and then required to allow it. */
    answers: AgentAnswers.optional(),
  })
  .refine(({ decision, remember }) => remember === undefined || decision === 'allow', {
    path: ['remember'],
    error: 'only an `allow` can be remembered',
  });
export type AnswerApproval = z.infer<typeof AnswerApproval>;

export const AuditEntry = z.object({
  id: Id,
  at: Timestamp,
  actorUserId: Id.nullable(),
  /** Null when no user acted, or one who is no longer a member of the organization. */
  actor: UserRef.nullable(),
  actorKind: z.enum(['user', 'system', 'runtime', 'api_token', 'webhook']),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string().nullable(),
  outcome: z.enum(['ok', 'denied', 'failed']),
  detail: z.record(z.string(), z.unknown()),
});
export type AuditEntry = z.infer<typeof AuditEntry>;
