import type { MachineSize } from '@yoke/contracts';
import type { NetworkReport, PrivateNetwork } from './private-networks.ts';

export interface ComputeCapabilities {
  /** `process` is the local development adapter only: it isolates nothing. */
  isolation: 'vm' | 'microvm' | 'process';
  /** What survives a pause. After `disk` no process is left, so a resume needs a new `bootstrap`. */
  pause: 'memory' | 'disk' | 'none';
  /** The longest the provider's own timer can be set to at once, if it has one. */
  maxLifetimeSeconds: number | null;
  egressPolicy: boolean;
  nestedContainers: boolean;
  /** Whether machines can join WireGuard networks. Then the adapter has `joinNetworks`. */
  privateNetworks: boolean;
  desktop: boolean;
  /** How the provider prevents duplicates of one machine key. */
  idempotency: 'key' | 'unique-name' | 'none';
  maxCpu: number;
  maxMemoryMib: number;
  /** The harness CLIs that new machines have. Null when only the image knows. */
  harnesses: readonly string[] | null;
}

/** One version of a provider's configuration. */
export interface ProviderProfile {
  id: string;
  kind: string;
  /** Provider-specific settings, validated by the adapter. */
  config: Readonly<Record<string, unknown>>;
}

/** What every call to a provider needs to know about whom it acts for. */
export interface ProviderContext {
  profile: ProviderProfile;
  /** Resolved from the secret store for this call. Never logged, stored or put in an error. */
  credentials: Readonly<Record<string, string>>;
}

export type ProfileValidation = { ok: true } | { ok: false; problems: string[] };

export interface CreateMachine {
  /** `<sessionId>:<generation>`. A repeat returns the same machine. */
  machineKey: string;
  /** When the platform will destroy the machine. Adapters set provider timers a little later. */
  lifetimeDeadlineAt: Date;
}

export interface MachineRef {
  machineKey: string;
  /** The provider's own identifier. */
  providerId: string;
}

/**
 * `created`: exists, runtime never started. `stopped`: exists, but nothing runs in it any more.
 * A machine that no longer exists has no observation.
 */
export type ObservedMachineState = 'created' | 'running' | 'paused' | 'stopped';

export interface MachineObservation {
  ref: MachineRef;
  state: ObservedMachineState;
  createdAt: Date;
}

export interface RuntimeBootstrap {
  /** Base URL of the api as seen from the machine, http(s) or ws(s). */
  controlPlaneUrl: string;
  /** Bound to one machine generation. */
  token: string;
  runtimeVersion: string;
}

export interface BootstrapReport {
  /** False when the runtime with this token was running already. */
  started: boolean;
  /** How long each step took, in milliseconds. Steps that were not needed are left out. */
  timings: Readonly<Record<string, number>>;
  /** What the machine did not have yet when the bootstrap began, although it was seen running. */
  waitedFor?: readonly string[];
}

/** The provider's own timer, which ends a machine that the platform failed to end. */
export interface Backstop {
  /** When the provider will destroy the machine. Null if it has no such timer. */
  firesAt: Date | null;
  /** The provider's reason for refusing a later time. The timer stays as `firesAt` says. */
  refused?: string;
}

/** Makes and destroys isolated machines. It does not run turns. */
export interface ComputeAdapter {
  readonly kind: string;
  /** May ask the provider for its limits. Uses documented ones when it does not answer. */
  capabilities(ctx: ProviderContext): Promise<ComputeCapabilities>;
  /** Checks configuration and credentials without creating anything. */
  validateProfile(ctx: ProviderContext): Promise<ProfileValidation>;
  /** Idempotent on `machineKey`. */
  create(ctx: ProviderContext, request: CreateMachine): Promise<MachineRef>;
  get(ctx: ProviderContext, ref: MachineRef): Promise<MachineObservation | null>;
  /** How large a machine that was just made is, as far as the provider says. For people to read. */
  size(ctx: ProviderContext, ref: MachineRef): Promise<MachineSize | null>;
  /**
   * Every machine of this platform that these credentials can see, for reconciliation. It may miss a
   * change of the last few seconds, and may include machines of another profile on the same account.
   */
  list(ctx: ProviderContext): AsyncIterable<MachineObservation>;
  /** Idempotent. Keeps the disk; keeps memory only if `capabilities.pause` is `memory`. */
  pause(ctx: ProviderContext, ref: MachineRef): Promise<void>;
  /** Idempotent. Also arms the backstop again, because a provider may move it on resume. */
  resume(ctx: ProviderContext, ref: MachineRef, lifetimeDeadlineAt: Date): Promise<Backstop>;
  /** Removes the machine and everything that belongs to it. Idempotent. */
  destroy(ctx: ProviderContext, ref: MachineRef): Promise<void>;
  /**
   * Sets the provider's timer to a little after the platform's deadline, or as late as the provider
   * allows. A machine that outlives `capabilities.maxLifetimeSeconds` needs this before it fires.
   */
  rearmBackstop(ctx: ProviderContext, ref: MachineRef, lifetimeDeadlineAt: Date): Promise<Backstop>;
  /**
   * Starts the runtime. Repeating it with the same token changes nothing while that runtime lives; a
   * new token replaces the running runtime, because the old one can no longer be trusted to connect.
   */
  bootstrap(ctx: ProviderContext, ref: MachineRef, boot: RuntimeBootstrap): Promise<BootstrapReport>;
  /**
   * Puts a running machine in exactly these networks. Only with `capabilities.privateNetworks`. A machine
   * has left all of them after a pause that keeps only the disk.
   */
  joinNetworks?(
    ctx: ProviderContext,
    ref: MachineRef,
    networks: readonly PrivateNetwork[],
  ): Promise<NetworkReport[]>;
}
