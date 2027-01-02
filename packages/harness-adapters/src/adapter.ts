import type {
  Attachment,
  BackgroundSupport,
  CompactionSupport,
  HarnessAuthMode,
  HarnessEvent,
  MachineServer,
  ModelCatalogue,
  ModelChoice,
  PermissionMode,
  PlanLimits,
  PluginPackage,
  PluginSupport,
  RemoveMachineServer,
  ServerUse,
  SkillPackage,
  TurnConnector,
  TurnStart,
} from '@yoke/contracts';
import type { RenewConnector } from './cli/connectors.ts';
import type { TurnControl } from './control.ts';
import type { ServerSignIns } from './server-sign-ins.ts';
import type { HarnessSignIn, SignInOptions } from './sign-in.ts';
import type { ReadLimitsOptions, VendorFetch } from './vendor-limits.ts';

export interface HarnessCapabilities {
  /** Can ask for approval while a turn runs. Without it, `ask` rules must be treated as `deny`. */
  liveApproval: boolean;
  interrupt: boolean;
  /** Can continue its own session on the same machine, given `harnessSessionId`. */
  resume: boolean;
  /** How it can be signed in. See ADR 0008. */
  authModes: readonly HarnessAuthMode[];
  /** The modes a turn can run in. See ADR 0022. */
  permissionModes: readonly PermissionMode[];
  /** Has a way to give images to the agent. Without it no turn gets any. See ADR 0028. */
  images: boolean;
  /** What it makes of plugins. Every harness gets their skills, commands and MCP servers. See ADR 0047. */
  plugins: PluginSupport;
  /** What a person can do while something runs next to the main agent. See ADR 0051. */
  background: BackgroundSupport;
  /**
   * Whether it compacts the conversation when a person asks for it with `/compact`. Each does it by itself when
   * the context of its model is full.
   */
  compaction: CompactionSupport;
}

/** An image of the message, in a file that is deleted after the turn. */
export interface TurnImage extends Pick<Attachment, 'name' | 'mediaType' | 'bytes'> {
  path: string;
}

/**
 * What an adapter needs to configure its harness for one turn. A null model or effort means the
 * harness's own default, also when it used something else earlier in the same session.
 */
export interface TurnContext
  extends
    Pick<TurnStart, 'turnId' | 'harnessSessionId' | 'toolRules' | 'gatewayUrl' | 'secretEnv'>,
    ModelChoice {
  /**
   * `toolRules` already say what `ask` and `auto` allow. In `plan` the adapter also refuses everything
   * that does not only read, except for the tools of the gateway, which decides about its own, and those of
   * `connectors`, about which the rules have decided.
   */
  permissionMode: PermissionMode;
  /** The directory the harness works in. It lives and dies with the machine. */
  workdir: string;
  /**
   * Where the harness's own files go, on the same machine. Set when `workdir` is a repository, in which
   * they would be in the way.
   */
  stateDir?: string;
  /** Variables for the harness and its tools that are no secret. Those of `secretEnv` win. */
  env?: Readonly<Record<string, string>>;
  /** Directories with commands of the platform. They go in front of the PATH of all that the agent runs. */
  toolPath?: readonly string[];
  /** All skills of the turn. Those of an earlier turn that are missing here must be gone from the machine. */
  skills?: readonly SkillPackage[];
  /** The same for plugins. Hooks and servers that are not allowed are not in here. */
  plugins?: readonly PluginPackage[];
  /** The servers of the harness's own configuration that the turn also uses. Missing: none of them. */
  servers?: ServerUse;
  /** What the harness connects to itself, with the access of the person. None that is missing here is left. */
  connectors?: readonly TurnConnector[];
}

/** Where a harness works, and where its own files are. */
export type HarnessPlace = Pick<TurnContext, 'workdir' | 'stateDir'>;

/** The MCP servers that a harness has in its own configuration on the machine. See ADR 0053. */
export interface OwnServers {
  /**
   * Variables that make the vendor's program use the configuration of the turns, for the shells of people.
   * HOME is theirs and stays.
   */
  shellEnv(place: HarnessPlace): Record<string, string>;
  /** All there are, as the next turn finds them and the last one saw them. Starts and calls none. */
  list(place: HarnessPlace, use: ServerUse): Promise<MachineServer[]>;
  /** With its sign-in. False: there is none with this name. */
  remove(place: HarnessPlace, server: RemoveMachineServer): Promise<boolean>;
}

export interface TurnInput extends TurnContext, Pick<TurnStart, 'input' | 'restore'> {
  /** In the order of the message. With images, `input` may be empty. */
  images?: readonly TurnImage[];
  /** What the agent should know about its machine. Goes in front of the message, for every harness alike. */
  note?: string;
  /** Another access to one of `connectors`. Missing: there is none to get. */
  renewConnector?: RenewConnector;
}

/** Turns one harness CLI into a common event stream. Runs inside the runtime. */
export interface HarnessAdapter {
  readonly kind: string;
  capabilities(): HarnessCapabilities;
  /** The models to offer. A turn may name others too; the harness then decides whether it knows them. */
  models(): ModelCatalogue;
  /** The installed harness's version. Throws if it is not installed. */
  version?(): Promise<string>;
  /**
   * Asks the vendor how much of the plan behind a stored subscription login is used. Runs in the control
   * plane, starts no turn, and sends the login to the vendor's own host only. All windows are in the answer.
   * Throws `LimitsUnavailableError`, or whatever `fetch` throws. Absent when the login cannot do it. See
   * ADR 0029.
   */
  readLimits?(login: string, fetch: VendorFetch): Promise<PlanLimits>;
  /**
   * The same with the vendor's own program, where only that may use the login. Runs in the sign-in service.
   * Throws `LimitsUnavailableError`.
   */
  readLimitsWithCli?(login: string, options: ReadLimitsOptions): Promise<PlanLimits>;
  /**
   * Connects a subscription with the vendor's own program, for harnesses that have a sign-in without a
   * browser of their own. Runs in the sign-in service, never in the runtime. Throws `SignInError`.
   */
  startSignIn?(options: SignInOptions): Promise<HarnessSignIn>;
  /** Absent: it uses no servers of its own configuration. */
  ownServers?: OwnServers;
  /** Absent: it cannot connect to a connector itself. */
  serverSignIns?: ServerSignIns;
  /** Writes harness configuration for this turn. Must not write `secretEnv` values to disk. */
  prepare(ctx: TurnContext): Promise<void>;
  /**
   * Runs one turn. The last event is `turn.completed` or `turn.failed`; an interrupted turn ends
   * with `turn.failed` and the error `interrupted`.
   */
  run(turn: TurnInput, control: TurnControl): AsyncIterable<HarnessEvent>;
}
