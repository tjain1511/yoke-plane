import type { ComputeCapabilities, ProviderContext } from '@yoke/compute-adapters';
import { FakeComputeAdapter, type FakeComputeOptions } from '@yoke/compute-adapters/testing';
import type { SessionEvent } from '@yoke/contracts';
import {
  addProviderProfileVersion,
  createProviderProfile,
  createSession,
  type Db,
  enableProviderProfile,
  getCurrentMachine,
  getTurn,
  type JsonObject,
  listAudit,
  listEvents,
  listProviderProfileVersions,
  type Machine,
  newId,
  postMessage,
  recordProfileCheck,
  setTurnStatus,
  type Trx,
  type Turn,
  updateMachine,
  withTenant,
} from '@yoke/db';
import { sessionInput, type TestTenant } from '@yoke/db/testing';
import type { Clock } from '@yoke/domain';
import { createSecretStore, putProviderCredentials } from '@yoke/secrets';
import { testKeyring } from '@yoke/secrets/testing';
import { pino } from 'pino';
import { clockTick } from './controller/clock.ts';
import { type CredentialResolver, storedCredentials } from './controller/credentials.ts';
import type { ControllerDeps, ControllerSettings } from './controller/deps.ts';
import { applyMachineEvent, withMachine } from './controller/transitions.ts';
import type { EventSender } from './events/send.ts';
import { createHandlers } from './jobs/handlers.ts';
import { JobRunner } from './jobs/runner.ts';

export class FakeClock implements Clock {
  #time = Date.now();
  now(): Date {
    return new Date(this.#time);
  }
  advance(seconds: number): void {
    this.#time += seconds * 1000;
  }
}

export const IDLE_SECONDS = 120;
export const LIFETIME_SECONDS = 600;
export const BOOT_SECONDS = 60;
export const SILENCE_SECONDS = 60;
export const GRACE_SECONDS = 30;
export const ALERT_SECONDS = 300;
export const CACHE_SECONDS = 300;

export interface HarnessOptions {
  capabilities?: Partial<ComputeCapabilities>;
  settings?: Partial<ControllerSettings>;
  credentials?: CredentialResolver;
  onBootstrap?: NonNullable<FakeComputeOptions['onBootstrap']>;
  sendEvent?: EventSender;
  adapter?: (clock: FakeClock) => FakeComputeAdapter;
}

/** One controller on a fake provider and a fake clock, with what the api would do done by hand. */
export class Harness {
  readonly clock = new FakeClock();
  readonly keyring = testKeyring();
  readonly secrets = createSecretStore({ keyring: this.keyring, clock: this.clock });
  readonly adapter: FakeComputeAdapter;
  readonly deps: ControllerDeps;
  readonly tenant: TestTenant;

  constructor(db: Db, tenant: TestTenant, options: HarnessOptions = {}) {
    this.tenant = tenant;
    this.adapter =
      options.adapter?.(this.clock) ??
      new FakeComputeAdapter({
        now: () => this.clock.now(),
        ...(options.capabilities && { capabilities: options.capabilities }),
        ...(options.onBootstrap && { onBootstrap: options.onBootstrap }),
      });
    this.deps = {
      db,
      clock: this.clock,
      log: pino({ level: 'silent' }),
      adapterFor: () => this.adapter,
      startedAt: this.clock.now(),
      credentials:
        options.credentials ??
        storedCredentials({ db, secrets: this.secrets, clock: this.clock, cacheSeconds: CACHE_SECONDS }),
      secrets: this.secrets,
      keyring: this.keyring,
      sendEvent: options.sendEvent ?? (() => Promise.reject(new Error('no receiver'))),
      settings: {
        controlPlaneUrl: 'http://api.test:8080',
        runtimeVersion: 'test',
        bootTimeoutSeconds: BOOT_SECONDS,
        runtimeSilenceSeconds: SILENCE_SECONDS,
        reconcileGraceSeconds: GRACE_SECONDS,
        cleanupAlertSeconds: ALERT_SECONDS,
        allowProcessIsolation: true,
        ...options.settings,
      },
    };
  }

  /** What the controller passes to the adapter, for calls a test makes itself. */
  get ctx(): ProviderContext {
    return { profile: { id: this.tenant.profileId, kind: 'local', config: {} }, credentials: {} };
  }

  /** Another worker on the same database and provider. */
  runner(workerId = 'w1'): JobRunner {
    return new JobRunner({
      db: this.deps.db,
      clock: this.clock,
      log: this.deps.log,
      workerId,
      handlers: createHandlers(this.deps),
      concurrency: 5,
      leaseSeconds: 60,
    });
  }
  /** Runs jobs until none is due at the current time. */
  async drain(): Promise<void> {
    const runner = this.runner();
    while ((await runner.tick()) > 0) await runner.settled();
  }
  /** What the api records while the runtimes of running machines are connected. */
  async heartbeat(): Promise<void> {
    await this.in((trx) =>
      trx
        .updateTable('session_vms')
        .set({ last_heartbeat_at: this.clock.now() })
        .where('status', '=', 'running')
        .execute(),
    );
  }
  /** Lets the clock loop and its jobs run once, with every runtime still there unless `silent`. */
  async tick({ silent = false }: { silent?: boolean } = {}): Promise<void> {
    if (!silent) await this.heartbeat();
    await clockTick(this.deps);
    await this.drain();
  }
  calls(operation: string): number {
    return this.adapter.calls.filter((call) => call.operation === operation).length;
  }

  in<T>(fn: (trx: Trx) => Promise<T>): Promise<T> {
    return withTenant(this.deps.db, this.tenant, fn);
  }
  async session(): Promise<{ sessionId: string; turnId: string }> {
    const input = sessionInput(this.tenant, this.clock.now());
    const { session, first } = await this.in((trx) =>
      createSession(trx, this.tenant, {
        ...input,
        effective: {
          ...input.effective,
          idleTimeoutSeconds: IDLE_SECONDS,
          maxLifetimeSeconds: LIFETIME_SECONDS,
        },
        firstMessage: 'hello',
      }),
    );
    if (!first) throw new Error('no first message');
    return { sessionId: session.id, turnId: first.turnId };
  }
  /** Another provider profile of the tenant, at its first version. One without a check is a draft. */
  async profile(
    versions: readonly { config?: JsonObject; apiKey?: string; draft?: boolean }[] = [{}],
  ): Promise<TestTenant> {
    const { tenant, secrets } = this;
    const now = this.clock.now();
    return this.in(async (trx) => {
      const name = `profile-${newId()}`;
      const created = await createProviderProfile(trx, tenant, { kind: 'daytona', name, now });
      if (!created.ok) throw new Error(created.error);
      const profileId = created.value.id;
      for (const { config = {}, apiKey } of versions) {
        const credentialSecretId =
          apiKey === undefined
            ? null
            : await putProviderCredentials(secrets, trx, tenant, { name, values: { apiKey } });
        await addProviderProfileVersion(trx, tenant, { profileId, config, credentialSecretId, now });
      }
      const stored = (await listProviderProfileVersions(trx, tenant, profileId)).reverse();
      for (const [index, { versionId }] of stored.entries()) {
        if (!versions[index]?.draft) await recordProfileCheck(trx, tenant, { versionId, problems: [], now });
      }
      await enableProviderProfile(trx, tenant, { profileId, version: 1 });
      return { ...tenant, profileId, profileVersionId: stored[0]?.versionId ?? '' };
    });
  }
  async message(sessionId: string): Promise<string> {
    const { turnId } = await this.in((trx) =>
      postMessage(trx, this.tenant, { sessionId, body: 'again', now: this.clock.now() }),
    );
    return turnId;
  }

  async machine(sessionId: string): Promise<Machine> {
    const machine = await this.in((trx) => getCurrentMachine(trx, this.tenant, sessionId));
    if (!machine) throw new Error('no machine');
    return machine;
  }
  async turn(turnId: string): Promise<Turn> {
    const turn = await this.in((trx) => getTurn(trx, this.tenant, turnId));
    if (!turn) throw new Error('no turn');
    return turn;
  }
  async events(sessionId: string): Promise<SessionEvent[]> {
    const stored = await this.in((trx) => listEvents(trx, this.tenant, { sessionId, afterSeq: 0 }));
    return stored.map(({ event }) => event);
  }
  /** The machine statuses the session's stream reported, in order. */
  async statuses(sessionId: string): Promise<string[]> {
    return (await this.events(sessionId)).flatMap((event) =>
      event.type === 'machine.status' ? [event.machine.status] : [],
    );
  }
  async audit(action: string): Promise<Record<string, unknown>[]> {
    const { items } = await this.in((trx) => listAudit(trx, this.tenant, { limit: 100 }));
    return items.filter((entry) => entry.action === action).map(({ detail }) => detail);
  }

  /** What the api does when the machine's runtime connects. */
  async connect(sessionId: string): Promise<Machine> {
    const { id } = await this.machine(sessionId);
    const running = await withMachine(this.deps, this.tenant, id, (trx, machine) =>
      applyMachineEvent(trx, this.deps, this.tenant, machine, 'runtime_connected'),
    );
    if (!running) throw new Error('no machine');
    return running;
  }
  /** Moves a turn through the states the api would. */
  async setTurn(turnId: string, ...path: Turn['status'][]): Promise<void> {
    for (const to of path) {
      const { status: from } = await this.turn(turnId);
      await this.in((trx) => setTurnStatus(trx, this.tenant, { turnId, from, to, now: this.clock.now() }));
    }
  }
  async setWorking(machineId: string, working: boolean): Promise<void> {
    await this.in((trx) => updateMachine(trx, this.tenant, machineId, { working }));
  }
  /** A session whose machine runs and whose first turn is done. */
  async runningSession(): Promise<{ sessionId: string; turnId: string; machine: Machine }> {
    const session = await this.session();
    await this.drain();
    const machine = await this.connect(session.sessionId);
    await this.setTurn(session.turnId, 'dispatched', 'running', 'completed');
    return { ...session, machine };
  }
}
