import { providerBackstopSeconds } from '@yoke/domain';
import type { MachineSize } from '@yoke/contracts';
import type {
  Backstop,
  BootstrapReport,
  ComputeAdapter,
  ComputeCapabilities,
  MachineObservation,
  MachineRef,
  ProviderContext,
  RuntimeBootstrap,
} from './adapter.ts';
import type { NetworkReport, PrivateNetwork } from './private-networks.ts';
import {
  ComputeRejectedError,
  ComputeTimeoutError,
  MachineNotFoundError,
  MachineNotRunningError,
} from './errors.ts';

export type FakeOperation =
  'create' | 'get' | 'list' | 'pause' | 'resume' | 'destroy' | 'bootstrap' | 'joinNetworks' | 'rearmBackstop';

/**
 * - `timeout-after-effect`: the operation happened, but the caller sees `ComputeTimeoutError`.
 * - `timeout-before-effect`: nothing happened, and the caller sees `ComputeTimeoutError`.
 * - `reject`: nothing happened, and the caller sees `ComputeRejectedError`.
 */
export type FaultMode = 'timeout-after-effect' | 'timeout-before-effect' | 'reject';

export interface FakeComputeOptions {
  kind?: string;
  capabilities?: Partial<ComputeCapabilities>;
  /** Of every machine. Without it nobody knows. */
  size?: MachineSize;
  now?: () => Date;
  /** Runs as part of a successful bootstrap, for example to start an in-process runtime. */
  onBootstrap?: (ref: MachineRef, boot: RuntimeBootstrap) => void | Promise<void>;
  /** Answers for a machine that joins private networks. Without it machines cannot. */
  onJoin?: (ref: MachineRef, networks: readonly PrivateNetwork[]) => NetworkReport[];
}

interface FakeMachine extends MachineObservation {
  profileId: string;
  /** Set only when `capabilities.maxLifetimeSeconds` is. */
  backstopAt: Date | null;
}

/**
 * An in-memory provider for controller tests. With a `maxLifetimeSeconds` it also has a timer of its
 * own that removes machines, like a real provider with such a limit.
 */
export class FakeComputeAdapter implements ComputeAdapter {
  readonly kind: string;
  /** Every operation attempted, in order, including ones that failed. */
  readonly calls: { operation: FakeOperation; machineKey: string | null }[] = [];
  /** The context of the last operation. */
  lastContext: ProviderContext | undefined;
  readonly #options: FakeComputeOptions;
  readonly #machines = new Map<string, FakeMachine>();
  readonly #faults: { operation: FakeOperation; mode: FaultMode }[] = [];
  #created = 0;

  constructor(options: FakeComputeOptions = {}) {
    this.#options = options;
    this.kind = options.kind ?? 'fake';
  }

  /** The next call of `operation` fails this way. Faults for one operation queue up. */
  failNext(operation: FakeOperation, mode: FaultMode): void {
    this.#faults.push({ operation, mode });
  }

  /** Machines that still exist. A test that cleans up ends with an empty inventory. */
  inventory(): MachineObservation[] {
    this.#expire();
    return [...this.#machines.values()].map(copy);
  }

  capabilities(): Promise<ComputeCapabilities> {
    return Promise.resolve({
      isolation: 'process',
      pause: 'memory',
      maxLifetimeSeconds: null,
      egressPolicy: false,
      nestedContainers: false,
      privateNetworks: this.#options.onJoin !== undefined,
      desktop: false,
      idempotency: 'key',
      maxCpu: 8,
      maxMemoryMib: 16_384,
      harnesses: null,
      ...this.#options.capabilities,
    });
  }

  validateProfile(): Promise<{ ok: true }> {
    return Promise.resolve({ ok: true });
  }

  create(
    ctx: ProviderContext,
    { machineKey, lifetimeDeadlineAt }: Parameters<ComputeAdapter['create']>[1],
  ): Promise<MachineRef> {
    return this.#perform('create', ctx, machineKey, () => {
      let machine = this.#machines.get(machineKey);
      if (!machine) {
        const ref = { machineKey, providerId: `fake-${String(++this.#created)}` };
        machine = {
          ref,
          state: 'created',
          createdAt: this.#now(),
          profileId: ctx.profile.id,
          backstopAt: this.#backstop(lifetimeDeadlineAt),
        };
        this.#machines.set(machineKey, machine);
      }
      return { ...machine.ref };
    });
  }

  get(ctx: ProviderContext, { machineKey }: MachineRef): Promise<MachineObservation | null> {
    return this.#perform('get', ctx, machineKey, () => {
      const machine = this.#machines.get(machineKey);
      return machine ? copy(machine) : null;
    });
  }

  size(): Promise<MachineSize | null> {
    return Promise.resolve(this.#options.size ?? null);
  }

  async *list(ctx: ProviderContext): AsyncGenerator<MachineObservation> {
    yield* await this.#perform('list', ctx, null, () =>
      [...this.#machines.values()].filter(({ profileId }) => profileId === ctx.profile.id).map(copy),
    );
  }

  pause(ctx: ProviderContext, ref: MachineRef): Promise<void> {
    return this.#perform('pause', ctx, ref.machineKey, () => {
      this.#live(ref).state = 'paused';
    });
  }

  resume(ctx: ProviderContext, ref: MachineRef, lifetimeDeadlineAt: Date): Promise<Backstop> {
    return this.#perform('resume', ctx, ref.machineKey, () => {
      const machine = this.#live(ref);
      // Without its memory the machine is up again, but nothing runs in it until the next bootstrap.
      if (machine.state === 'paused') {
        machine.state = this.#options.capabilities?.pause === 'disk' ? 'stopped' : 'running';
      }
      machine.backstopAt = this.#backstop(lifetimeDeadlineAt);
      return { firesAt: machine.backstopAt };
    });
  }

  destroy(ctx: ProviderContext, ref: MachineRef): Promise<void> {
    return this.#perform('destroy', ctx, ref.machineKey, () => {
      this.#machines.delete(ref.machineKey);
    });
  }

  rearmBackstop(ctx: ProviderContext, ref: MachineRef, lifetimeDeadlineAt: Date): Promise<Backstop> {
    return this.#perform('rearmBackstop', ctx, ref.machineKey, () => {
      const machine = this.#existing(ref);
      machine.backstopAt = this.#backstop(lifetimeDeadlineAt);
      return { firesAt: machine.backstopAt };
    });
  }

  bootstrap(ctx: ProviderContext, ref: MachineRef, boot: RuntimeBootstrap): Promise<BootstrapReport> {
    return this.#perform('bootstrap', ctx, ref.machineKey, async () => {
      this.#existing(ref).state = 'running';
      await this.#options.onBootstrap?.(ref, boot);
      return { started: true, timings: {} };
    });
  }

  joinNetworks(
    ctx: ProviderContext,
    ref: MachineRef,
    networks: readonly PrivateNetwork[],
  ): Promise<NetworkReport[]> {
    return this.#perform('joinNetworks', ctx, ref.machineKey, () => {
      this.#existing(ref);
      return this.#options.onJoin?.(ref, networks) ?? [];
    });
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date();
  }

  #backstop(lifetimeDeadlineAt: Date): Date | null {
    const ceiling = this.#options.capabilities?.maxLifetimeSeconds ?? null;
    if (ceiling === null) return null;
    const now = this.#now();
    const lifetime = { createdAt: lifetimeDeadlineAt, maxLifetimeSeconds: 0 };
    return new Date(now.getTime() + providerBackstopSeconds(lifetime, now, ceiling) * 1000);
  }

  /** What the provider's own timer does. */
  #expire(): void {
    for (const [key, { backstopAt }] of this.#machines) {
      if (backstopAt && backstopAt <= this.#now()) this.#machines.delete(key);
    }
  }

  #existing(ref: MachineRef): FakeMachine {
    const machine = this.#machines.get(ref.machineKey);
    if (!machine) throw new MachineNotFoundError(ref);
    return machine;
  }

  #live(ref: MachineRef): FakeMachine {
    const machine = this.#existing(ref);
    if (machine.state === 'created') throw new MachineNotRunningError(ref);
    return machine;
  }

  async #perform<T>(
    operation: FakeOperation,
    ctx: ProviderContext,
    machineKey: string | null,
    effect: () => T | Promise<T>,
  ): Promise<T> {
    this.calls.push({ operation, machineKey });
    this.lastContext = ctx;
    this.#expire();
    const index = this.#faults.findIndex((fault) => fault.operation === operation);
    const mode = index < 0 ? undefined : this.#faults.splice(index, 1)[0]?.mode;
    // Lets concurrent callers interleave, as they would with a real provider.
    await Promise.resolve();
    if (mode === 'timeout-before-effect') throw new ComputeTimeoutError(`${operation} timed out`);
    if (mode === 'reject') throw new ComputeRejectedError(`${operation} was rejected`);
    const result = await effect();
    if (mode === 'timeout-after-effect') throw new ComputeTimeoutError(`${operation} timed out`);
    return result;
  }
}

const copy = ({ ref, state, createdAt }: MachineObservation): MachineObservation => ({
  ref: { ...ref },
  state,
  createdAt,
});
