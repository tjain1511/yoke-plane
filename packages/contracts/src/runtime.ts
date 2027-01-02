import { z } from 'zod';
import { ActivityId } from './activities.ts';
import {
  AccessPort,
  ListeningPort,
  MachineAccessKind,
  MachineBrowser,
  MAX_LISTENING_PORTS,
} from './access.ts';
import { Attachment } from './attachments.ts';
import { PackagesReported, UnavailableResource } from './availability.ts';
import { HarnessKind, Id, Timestamp, ToolEffect } from './common.ts';
import { HarnessEvent } from './events.ts';
import {
  ConnectorCredentialRequest,
  ConnectorCredentialResult,
  MAX_TURN_CONNECTORS,
  TurnConnector,
} from './harness-connectors.ts';
import {
  CloneProgress,
  CommitAuthor,
  GitCloneProblem,
  MAX_SESSION_REPOSITORIES,
  PullRequestAnswer,
  PullRequestAsk,
  RepositoryTask,
  RepositoryEvent,
  RepositoryOutcome,
  TurnGitHost,
  TurnRepository,
} from './git.ts';
import { ServerUse } from './machine-servers.ts';
import { ModelChoice } from './models.ts';
import { PermissionMode } from './modes.ts';
import {
  Artifact,
  ArtifactReply,
  ArtifactTitle,
  WorkspaceOutcome,
  WorkspaceOverview,
  WorkspacePath,
  WorkspaceTask,
} from './workspace.ts';
import { MAX_SESSION_PLUGINS, TurnPlugin } from './plugins.ts';
import { AgentAnswers } from './questions.ts';
import { MAX_SESSION_SKILLS, TurnSkill } from './skills.ts';

/**
 * Frames on the WebSocket the in-VM runtime opens to the control plane.
 * See docs/architecture/components.md, "Runtime protocol".
 */
export const RUNTIME_PROTOCOL_VERSION = 1;

/**
 * PostgreSQL NOTIFY channel that says "there may be something to send to this machine's
 * runtime". Payload: `<organizationId>:<machineId>` (IDs only). Whichever api instance holds
 * that runtime's socket reads the database and sends what is due: a queued turn, an answered
 * approval, a requested interrupt. Senders never need to know which instance that is.
 */
export const RUNTIME_CONTROL_CHANNEL = 'runtime_control';

/** The `error` of a `turn.failed` harness event when the turn ended because it was interrupted. */
export const TURN_INTERRUPTED_ERROR = 'interrupted';

/** A tool the platform has already decided about for this turn. */
export const ToolRule = z.object({
  server: z.string(),
  tool: z.string(),
  effect: ToolEffect,
});
export type ToolRule = z.infer<typeof ToolRule>;

/** What an agent uses from one message on. */
export const AgentChoice = z.object({
  ...ModelChoice.shape,
  permissionMode: PermissionMode,
  toolRules: z.array(ToolRule),
});
export type AgentChoice = z.infer<typeof AgentChoice>;

export const RestoreContext = z.object({
  /**
   * Retained conversation rendered as text: the newest messages within the budget, and before them a
   * summary of the older ones that did not fit, if there are any.
   */
  text: z.string(),
  omittedMessages: z.number().int().nonnegative(),
});
export type RestoreContext = z.infer<typeof RestoreContext>;

export const TurnStart = z.object({
  type: z.literal('turn.start'),
  turnId: Id,
  harness: HarnessKind,
  input: z.string(),
  /** Present only on the first turn of a machine generation after a replacement. */
  restore: RestoreContext.nullable(),
  /** The harness's own session to continue, when this machine already ran a turn. */
  harnessSessionId: z.string().nullable(),
  /** Null, or missing: what the harness takes by itself, also when it did something else before. */
  ...ModelChoice.partial().shape,
  /** Missing from a control plane that does not know of modes, which means `ask`. */
  permissionMode: PermissionMode.optional(),
  toolRules: z.array(ToolRule),
  /**
   * The MCP server `yoke` of this session. Null without connectors. A secret: its query holds a token
   * that works until the turn ends.
   */
  gatewayUrl: z.string().nullable(),
  /** Environment for this turn only. Never logged, never written to disk by the runtime. */
  secretEnv: z.record(z.string(), z.string()),
  /**
   * Set when the session has secret bindings: the runtime then serves their current values to the
   * processes of this turn. `aws` when one of them is for AWS SDKs. A control plane that sends this
   * understands `credentials.request`.
   */
  credentials: z.object({ aws: z.boolean(), awsRegion: z.string().optional() }).optional(),
  /** Where the turn works, from a control plane that understands `git.credentials.request`. */
  repository: TurnRepository.optional(),
  /** All repositories of the session, the first of which is `repository`: a runtime of before knows only that. */
  repositories: z.array(TurnRepository).max(MAX_SESSION_REPOSITORIES).optional(),
  /** Hosts that git may sign in to for any repository, not only for those of the session. */
  gitHosts: z.array(TurnGitHost).optional(),
  /**
   * The images of the message, for the runtime to fetch with `image.request`. Only sent to one that said
   * in its hello that it can.
   */
  images: z.array(Attachment).optional(),
  /**
   * All skills of this turn, for the runtime to fetch with `skill.request` unless it has them. Skills of
   * earlier turns that are missing here are taken off the machine. Only sent to a runtime that said in its
   * hello that it can.
   */
  skills: z.array(TurnSkill).max(MAX_SESSION_SKILLS).optional(),
  /** All plugins of this turn, by the same rules: fetched with `plugin.request`. */
  plugins: z.array(TurnPlugin).max(MAX_SESSION_PLUGINS).optional(),
  /**
   * The control plane takes `workspace.report` after the turn, and files up to this size as artifacts. Null:
   * it keeps none. Only sent to a runtime with `workspace` in its hello.
   */
  workspace: z.object({ maxArtifactBytes: z.number().int().positive().nullable() }).optional(),
  /**
   * What the turn starts without, for the agent to know. A control plane that sends this understands
   * `packages.reported`.
   */
  unavailable: z.array(UnavailableResource).optional(),
  /** Skills or plugins were missing the last time: also say when all of them are there. */
  reportPackages: z.boolean().optional(),
  /** The names of what was missing in the turn before and is there again. */
  availableAgain: z.array(z.string()).optional(),
  /**
   * The harness also uses the MCP servers of its own configuration on the machine, as this says. Missing: it
   * uses none, because the settings say so or the control plane does not know of them.
   */
  servers: ServerUse.optional(),
  /**
   * The connectors that the harness connects to itself. `toolRules` has rules for each, under its name.
   * Only sent to a runtime that said in its hello that it can.
   */
  connectors: z.array(TurnConnector).max(MAX_TURN_CONNECTORS).optional(),
  /** Whether the agent may use the browser of the desktop. Missing: yes. */
  agentBrowser: z.boolean().optional(),
  /** The request that asked for the turn. The runtime only writes it in its log. */
  requestId: Id.optional(),
});
export type TurnStart = z.infer<typeof TurnStart>;

/** `environment`: every variable that comes from a binding. `aws`: the keys for AWS SDKs. */
export const CredentialsKind = z.enum(['environment', 'aws']);
export type CredentialsKind = z.infer<typeof CredentialsKind>;

/** Answers one `credentials.request`. Never logged, never written to disk by the runtime. */
export const CredentialsResult = z.object({
  type: z.literal('credentials.result'),
  turnId: Id.nullable(),
  requestId: Id,
  result: z.discriminatedUnion('ok', [
    z.object({
      ok: z.literal(true),
      /** By variable. For `aws` the three names that AWS uses. */
      values: z.record(z.string(), z.string()),
      /** When the first of them ends. Null when none does, as far as is known. */
      expiresAt: Timestamp.nullable(),
    }),
    /** A sentence without any value in it. */
    z.object({ ok: z.literal(false), error: z.string() }),
  ]),
});
export type CredentialsResult = z.infer<typeof CredentialsResult>;

/**
 * Everything that the whole machine has of its session now, and not only its turns: the terminal, SSH, editors
 * and what runs in the background. Replaces what was sent before. Only sent to a runtime with `environment` in
 * its hello. Never logged, never in an event, and never on a disk: only in memory and in a file on a file
 * system in memory that the user of the session alone can read.
 */
export const EnvironmentSet = z.object({
  type: z.literal('environment.set'),
  /** Counts within one connection. The runtime names it when it is done. */
  revision: z.number().int().positive(),
  variables: z
    .array(
      z.object({
        name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/),
        value: z.string(),
        /** The runtime removes it then, unless it got another one. Null when nobody knows. */
        expiresAt: Timestamp.nullable(),
      }),
    )
    .max(1_000),
  /** AWS programs get keys through `credentials.request`, and so ones that are always current. */
  aws: z.object({ region: z.string().nullable() }).nullable(),
  /** Git signs in to this host with `GITHUB_TOKEN` where nothing narrower does. */
  git: z.object({ url: z.url({ protocol: /^https?$/ }), username: z.string() }).nullable(),
  /** One line each for a person at a shell, such as where to sign in again. Without any value in it. */
  notices: z.array(z.string().max(1_000)).max(50),
});
export type EnvironmentSet = z.infer<typeof EnvironmentSet>;

/** Answers one `git.credentials.request`. Never logged, never written to disk by the runtime. */
export const GitCredentialsResult = z.object({
  type: z.literal('git.credentials.result'),
  requestId: Id,
  result: z.discriminatedUnion('ok', [
    z.object({
      ok: z.literal(true),
      username: z.string(),
      password: z.string(),
      /** Null when that is not known. */
      expiresAt: Timestamp.nullable(),
    }),
    /** `error` is a sentence for the person who reads what git printed. */
    z.object({ ok: z.literal(false), problem: GitCloneProblem, error: z.string() }),
  ]),
});
export type GitCredentialsResult = z.infer<typeof GitCredentialsResult>;

/** Answers one `pull_request.request`. */
export const PullRequestResult = z.object({
  type: z.literal('pull_request.result'),
  requestId: Id,
  result: PullRequestAnswer,
});
export type PullRequestResult = z.infer<typeof PullRequestResult>;

/** The most of an image that travels in one frame. */
export const IMAGE_CHUNK_BYTES = 512 * 1024;

/** Answers one `image.request`. */
export const ImageResult = z.object({
  type: z.literal('image.result'),
  requestId: Id,
  result: z.discriminatedUnion('ok', [
    /** The bytes from the offset on, as many as fit in one frame. */
    z.object({ ok: z.literal(true), data: z.base64() }),
    z.object({ ok: z.literal(false), error: z.string() }),
  ]),
});
export type ImageResult = z.infer<typeof ImageResult>;

/** The most of a skill that travels in one frame. */
export const SKILL_CHUNK_BYTES = 512 * 1024;

/** Answers one `skill.request`. */
export const SkillResult = z.object({
  type: z.literal('skill.result'),
  requestId: Id,
  /** The bytes of the package from the offset on, as many as fit in one frame. */
  result: ImageResult.shape.result,
});
export type SkillResult = z.infer<typeof SkillResult>;

/** Answers one `plugin.request`, in parts of the same size. */
export const PluginResult = z.object({
  type: z.literal('plugin.result'),
  requestId: Id,
  result: ImageResult.shape.result,
});
export type PluginResult = z.infer<typeof PluginResult>;

/**
 * Asks the runtime to dial out a second socket for the bytes of one access grant, at
 * `/runtime/v1/access/<grantId>` with `Authorization: Bearer <token>`. Sent at most once.
 */
export const AccessOpen = z.object({
  type: z.literal('access.open'),
  grantId: Id,
  kind: MachineAccessKind,
  /** On the machine's own loopback address. Null for a terminal, a process and a desktop. */
  port: AccessPort.nullable(),
  /** For a desktop. The machine holds to it, whatever the browser sends. Missing means the least. */
  desktop: z.object({ viewOnly: z.boolean(), clipboard: z.boolean() }).optional(),
  /** The api instance that waits for the socket. Null: where the control channel goes. */
  url: z.string().nullable(),
  /** Works once. Never logged. */
  token: z.string().min(20),
  /** The runtime ends it by itself after that, should the control plane not. */
  maxSeconds: z.number().int().positive(),
  /**
   * Bytes of output that may wait for an `ack`. An older control plane sends none and never
   * acknowledges anything, so without it there is no limit.
   */
  window: z.number().int().positive().optional(),
});
export type AccessOpen = z.infer<typeof AccessOpen>;

/**
 * Something to do with the repository between turns. Sent at most once, and answered with one
 * `repository.result`. `commit` and `push` are refused while a turn runs.
 */
export const RepositoryRequest = z.object({
  type: z.literal('repository.request'),
  requestId: Id,
  /** Missing: the first. */
  repositoryId: Id.optional(),
  /** `clone` and `forget` only go to a runtime that said in its hello that it can. */
  action: RepositoryTask,
  /** For `clone`. */
  repository: TurnRepository.optional(),
  /** For `commit`. */
  author: CommitAuthor.nullable(),
  /** The runtime gives up after that. */
  maxSeconds: z.number().int().positive(),
});
export type RepositoryRequest = z.infer<typeof RepositoryRequest>;

/**
 * A question about the workspace, or a file to keep. Sent at most once, only to a runtime with `workspace`
 * in its hello, and answered with one `workspace.result`. Questions are also answered while a turn runs.
 */
export const WorkspaceRequest = z.object({
  type: z.literal('workspace.request'),
  requestId: Id,
  task: WorkspaceTask,
  /** The runtime gives up after that. */
  maxSeconds: z.number().int().positive(),
});
export type WorkspaceRequest = z.infer<typeof WorkspaceRequest>;

/** Control plane -> runtime. */
export const ControlFrame = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('welcome'),
    protocol: z.literal(RUNTIME_PROTOCOL_VERSION),
    sessionId: Id,
    generation: z.number().int().positive(),
    /**
     * Replaces the token of the hello for the next reconnect. Every successful handshake returns a
     * fresh one. The token of the hello works until this one was presented, so a runtime that never
     * received the welcome tries again with what it has.
     */
    resumeToken: z.string().min(20),
    /** As in `turn.start`, for a browser that a person opens before the first turn. */
    agentBrowser: z.boolean().optional(),
    /** An `environment.set` follows at once. Shells wait a moment for it. */
    environment: z.boolean().optional(),
  }),
  /** Sent instead of `welcome`, then the socket closes. The runtime must not retry. */
  z.object({
    type: z.literal('rejected'),
    reason: z.enum(['bad_token', 'unsupported_protocol', 'machine_gone']),
  }),
  TurnStart,
  z.object({ type: z.literal('turn.ack'), turnId: Id, throughSeq: z.number().int().nonnegative() }),
  z.object({
    type: z.literal('approval.resolve'),
    turnId: Id,
    approvalId: z.string(),
    decision: z.enum(['allow', 'deny']),
    /** Of a question that was allowed. */
    answers: AgentAnswers.optional(),
    /** Take the place of all rules for the same servers: the answer counts for more than this call. */
    toolRules: z.array(ToolRule).optional(),
  }),
  z.object({
    type: z.literal('turn.interrupt'),
    turnId: Id,
    /**
     * Only the main agent stops. The turn goes on while anything else runs. Only sent to a runtime with
     * `messages` in its hello, whose harness can do it.
     */
    keepBackground: z.boolean().optional(),
  }),
  /**
   * One more message for a turn that runs. The turn answers `message.taken` once the harness has it; until
   * then the message still waits for a turn of its own. May be sent again. Only sent to a runtime with
   * `messages` in its hello.
   */
  z.object({
    type: z.literal('turn.message'),
    turnId: Id,
    messageId: Id,
    text: z.string(),
    /** To fetch with `image.request` for `turnId`, the turn that the message would have had for itself. */
    images: z.object({ turnId: Id, items: z.array(Attachment) }).optional(),
    /** What the main agent uses from this message on. */
    choice: AgentChoice,
  }),
  /** What a person writes to one agent of the turn. May be sent again. By the same rule. */
  z.object({
    type: z.literal('activity.message'),
    turnId: Id,
    activityId: ActivityId,
    messageId: Id,
    text: z.string(),
  }),
  /** Stops this one, and nothing else. Only sent to a runtime with `activities` in its hello. */
  z.object({ type: z.literal('activity.stop'), turnId: Id, activityId: ActivityId }),
  CredentialsResult,
  EnvironmentSet,
  GitCredentialsResult,
  ConnectorCredentialResult,
  PullRequestResult,
  ImageResult,
  SkillResult,
  PluginResult,
  AccessOpen,
  RepositoryRequest,
  WorkspaceRequest,
  z.object({ type: z.literal('artifact.reply'), requestId: Id, reply: ArtifactReply }),
  z.object({ type: z.literal('shutdown'), reason: z.string() }),
]);
export type ControlFrame = z.infer<typeof ControlFrame>;

/** Runtime -> control plane. */
export const RuntimeFrame = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    protocol: z.literal(RUNTIME_PROTOCOL_VERSION),
    token: z.string().min(20),
    runtimeVersion: z.string(),
    harnesses: z.array(HarnessKind),
    /** What interactive access this machine can offer. Missing: none, from a runtime without it. */
    access: z.array(MachineAccessKind).optional(),
    /** It can fetch the images of a message. Missing: a runtime from before there were any. */
    images: z.boolean().optional(),
    /** It can fetch skills and give them to its harnesses. Missing: a runtime from before there were any. */
    skills: z.boolean().optional(),
    /** The same for plugins. */
    plugins: z.boolean().optional(),
    /** It reports activities and can stop one. Missing: a runtime that ends them with the answer. */
    activities: z.boolean().optional(),
    /** It takes messages for a turn that runs, and answers to questions. Missing: each message waits. */
    messages: z.boolean().optional(),
    /** It can clone a repository between turns, and forget one. Missing: the next turn does it. */
    repositories: z.boolean().optional(),
    /**
     * It answers questions about its files and keeps artifacts, as `WORKSPACE_VERSION` says. Missing: a
     * runtime from before there were any.
     */
    workspace: z.number().int().positive().optional(),
    /** It takes `connectors` with a turn. Missing: a runtime from before there were any. */
    connectors: z.boolean().optional(),
    /** It takes `environment.set`. Missing: only its turns have the values of the session. */
    environment: z.boolean().optional(),
  }),
  /** The values of an `environment.set` are in place, and those that it no longer had are gone. */
  z.object({ type: z.literal('environment.applied'), revision: z.number().int().positive() }),
  /** `seq` starts at 1 per turn and has no gaps; resent after reconnect from the last ack. */
  z.object({
    type: z.literal('turn.event'),
    turnId: Id,
    seq: z.number().int().positive(),
    event: z.discriminatedUnion('type', [
      ...HarnessEvent.options,
      ...RepositoryEvent.options,
      PackagesReported,
    ]),
  }),
  ConnectorCredentialRequest,
  /** A process wants values that are current. Sent at most once a second or so. */
  z.object({
    type: z.literal('credentials.request'),
    /** Null: a process outside of turns. Only to a control plane that sent an `environment.set`. */
    turnId: Id.nullable(),
    requestId: Id,
    kind: CredentialsKind,
  }),
  /**
   * Git on the machine wants to reach a repository, during a turn or from a terminal. The control plane
   * decides whether the session may reach it.
   */
  z.object({
    type: z.literal('git.credentials.request'),
    requestId: Id,
    protocol: z.string().max(20),
    /** With its port, if it is not the usual one. */
    host: z.string().max(300),
    path: z.string().max(1_000),
    /** The host refused the last one: do not give the same again. */
    fresh: z.boolean(),
  }),
  /**
   * The agent of the running turn wants to open the pull request of its branch, or to know how it stands.
   * Only sent when the turn came with `agentPullRequests`.
   */
  z.object({
    type: z.literal('pull_request.request'),
    requestId: Id,
    turnId: Id,
    /** Missing: the first. */
    repositoryId: Id.optional(),
    ask: PullRequestAsk,
  }),
  /** Wants a part of an image of the turn it was given. Refused for any other image. */
  z.object({
    type: z.literal('image.request'),
    requestId: Id,
    turnId: Id,
    attachmentId: Id,
    offset: z.number().int().nonnegative(),
  }),
  /** Wants a part of a skill of the turn it was given. Refused for any other skill. */
  z.object({
    type: z.literal('skill.request'),
    requestId: Id,
    turnId: Id,
    skillVersionId: Id,
    offset: z.number().int().nonnegative(),
  }),
  /** The same for a plugin. */
  z.object({
    type: z.literal('plugin.request'),
    requestId: Id,
    turnId: Id,
    pluginVersionId: Id,
    offset: z.number().int().nonnegative(),
  }),
  /** The socket of `access.open` could not be opened: wrong instance, no network, refused token. */
  z.object({ type: z.literal('access.failed'), grantId: Id }),
  /** How far the clone is that a `repository.request` asked for. In a turn it is an event of the turn. */
  z.object({ type: z.literal('repository.progress'), repositoryId: Id, ...CloneProgress.shape }),
  z.object({ type: z.literal('repository.result'), requestId: Id, outcome: RepositoryOutcome }),
  z.object({ type: z.literal('workspace.result'), requestId: Id, outcome: WorkspaceOutcome }),
  /** The repositories after a turn, when something is not as in the last report. */
  z.object({ type: z.literal('workspace.report'), overview: WorkspaceOverview }),
  /**
   * A file to keep. The control plane says from where on it wants the bytes, and answers each part the same
   * way until it has all of them. One file at a time.
   */
  z.object({
    type: z.literal('artifact.offer'),
    requestId: Id,
    turnId: Id.nullable(),
    path: WorkspacePath,
    title: ArtifactTitle.nullable(),
    bytes: z.number().int().nonnegative(),
    sha256: Artifact.shape.sha256,
  }),
  z.object({
    type: z.literal('artifact.part'),
    requestId: Id,
    offset: z.number().int().nonnegative(),
    data: z.base64(),
  }),
  /** What is true of the machine now. Sent after each connection, and when it changes. */
  z.object({
    type: z.literal('machine.report'),
    listening: z.array(ListeningPort).max(MAX_LISTENING_PORTS),
    /** Where terminals and SSH logins start. */
    directory: z.string().max(1_000),
    /** Missing: it has none to share, or its runtime is from before there was one. */
    browser: MachineBrowser.optional(),
  }),
  z.object({ type: z.literal('heartbeat'), working: z.boolean(), activeTurnId: Id.nullable() }),
]);
export type RuntimeFrame = z.infer<typeof RuntimeFrame>;
/** What the events of a turn can be. */
export type TurnEvent = Extract<RuntimeFrame, { type: 'turn.event' }>['event'];
