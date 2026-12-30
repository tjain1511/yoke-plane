import type { MachineObservation } from '@yoke/compute-adapters';
import {
  appendAudit,
  closeFinishedUsage,
  getMachine,
  getProviderProfile,
  listLiveMachines,
  listMachinesByKey,
  listProviderProfileRefs,
  type MachineRef,
  type TenantScope,
  withTenant,
} from '@yoke/db';
import { isLiveMachine } from '@yoke/domain';
import { enqueue, type JobKind } from '../jobs/kinds.ts';
import { cleanupAlerts, reconcileErrors, repairs } from '../metrics.ts';
import { computeFor, computeForProfile, destroyAndVerify, observe } from './compute.ts';
import { type ControllerDeps, secondsBetween } from './deps.ts';
import { auditMachine, beginDestroy, markLost, withMachine } from './transitions.ts';

/** `<sessionId>:<generation>`. Anything else at a provider is not ours and is never touched. */
const MACHINE_KEY = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[1-9]\d*$/;
const PAGE = 200;

/** Compares the database with the providers and repairs the differences. */
export class Reconciler {
  readonly #deps: ControllerDeps;
  /** Machines already reported as stuck, so that each is reported once per worker. */
  readonly #reported = new Set<string>();

  constructor(deps: ControllerDeps) {
    this.#deps = deps;
  }

  async tick(): Promise<void> {
    const { db } = this.#deps;
    for await (const machine of pages((after) => listLiveMachines(db, { after, limit: PAGE }))) {
      await this.#guard(named(machine), () => this.#checkMachine(machine));
    }
    for await (const profile of pages((after) => listProviderProfileRefs(db, { after, limit: PAGE }))) {
      await this.#guard({ organizationId: profile.organizationId, profileId: profile.id }, () =>
        this.#destroyOrphans(profile, profile.id),
      );
    }
    await this.#guard({ subject: 'usage' }, async () => {
      const closed = await closeFinishedUsage(db);
      repairs.inc({ action: 'usage_closed' }, closed);
      if (closed > 0) this.#deps.log.warn({ closed }, 'closed usage records of machines that are gone');
    });
  }

  /** One machine or provider in trouble must not keep the others from being checked. */
  async #guard(subject: Record<string, string>, check: () => Promise<void>): Promise<void> {
    try {
      await check();
    } catch (error) {
      reconcileErrors.inc();
      this.#deps.log.error({ err: error, ...subject }, 'could not reconcile');
    }
  }

  async #checkMachine(ref: MachineRef): Promise<void> {
    const { clock, settings } = this.#deps;
    const age = secondsBetween(ref.statusChangedAt, clock.now());
    switch (ref.status) {
      case 'destroying':
        await this.#enqueue(ref, 'vm.destroy');
        if (age > settings.cleanupAlertSeconds) await this.#reportStuck(ref, age);
        return;
      case 'requested':
      case 'provisioning':
        // Whether or not the provider made the machine, continuing ends with exactly one.
        if (age >= settings.reconcileGraceSeconds) await this.#enqueue(ref, 'vm.continue_provision');
        return;
      default:
        await this.#compareWithProvider(ref, age);
    }
  }

  async #compareWithProvider(ref: MachineRef, age: number): Promise<void> {
    const deps = this.#deps;
    const { settings } = deps;
    const tenant = { organizationId: ref.organizationId };
    const machine = await withTenant(deps.db, tenant, (trx) => getMachine(trx, tenant, ref.id));
    if (machine?.status !== ref.status) return;
    const observation = await observe(await computeFor(deps, tenant, machine, 'reconcile'), machine);

    const starting = ref.status === 'booting' || ref.status === 'resuming';
    // A provider may list a new machine late.
    if (!observation && ref.status === 'booting' && age < settings.reconcileGraceSeconds) return;
    // A runtime that ended while starting is left to the boot timeout, which tries once more.
    if (!observation || (observation.state === 'stopped' && !starting)) {
      await withMachine(deps, tenant, ref.id, async (trx, current) => {
        // Someone acted on the machine while the provider was asked. Look again next time.
        const unchanged =
          current.status === ref.status &&
          current.statusChangedAt.getTime() === ref.statusChangedAt.getTime();
        if (!unchanged) return;
        if (observation) await beginDestroy(trx, deps, tenant, current, 'machine_lost');
        else await markLost(trx, deps, tenant, current);
        repairs.inc({ action: 'machine_lost' });
        deps.log.warn({ ...named(ref), status: ref.status }, 'machine lost');
      });
      return;
    }
    // Normally these jobs exist already. This covers one that was lost.
    if (starting && age >= settings.bootTimeoutSeconds) await this.#enqueue(ref, 'vm.boot_timeout');
    if (ref.status === 'pausing' && age >= settings.reconcileGraceSeconds) {
      await this.#enqueue(ref, 'vm.pause');
    }
  }

  async #enqueue(ref: MachineRef, kind: Exclude<JobKind, 'turn.dispatch'>): Promise<void> {
    const { db, clock } = this.#deps;
    const tenant = { organizationId: ref.organizationId };
    const job = { key: ref.id, runAt: clock.now() };
    await withTenant(db, tenant, async (trx) => {
      if (kind === 'vm.destroy') {
        await enqueue(trx, tenant, { ...job, kind, payload: { machineId: ref.id, reason: 'retry' } });
      } else {
        await enqueue(trx, tenant, { ...job, kind, payload: { machineId: ref.id } });
      }
    });
  }

  async #reportStuck(ref: MachineRef, age: number): Promise<void> {
    if (this.#reported.has(ref.id)) return;
    const deps = this.#deps;
    const tenant = { organizationId: ref.organizationId };
    deps.log.error(
      { ...named(ref), seconds: Math.round(age) },
      'a machine could not be destroyed for too long',
    );
    await withTenant(deps.db, tenant, (trx) =>
      auditMachine(trx, deps, tenant, ref, 'cleanup.stuck', { outcome: 'failed' }),
    );
    cleanupAlerts.inc();
    this.#reported.add(ref.id);
  }

  async #destroyOrphans(tenant: TenantScope, profileId: string): Promise<void> {
    const deps = this.#deps;
    const profile = await withTenant(deps.db, tenant, (trx) => getProviderProfile(trx, tenant, profileId));
    // One that never passed validation cannot have machines, and asking would only fail.
    if (!profile || profile.validatedAt === null) return;
    const compute = await computeForProfile(deps, tenant, profile, 'reconcile');

    const candidates: MachineObservation[] = [];
    for await (const machine of compute.adapter.list(compute.ctx)) {
      const age = secondsBetween(machine.createdAt, deps.clock.now());
      // A young machine may belong to a row this process has not seen, or be on its way out.
      if (MACHINE_KEY.test(machine.ref.machineKey) && age >= deps.settings.reconcileGraceSeconds) {
        candidates.push(machine);
      }
    }
    for (let start = 0; start < candidates.length; start += PAGE) {
      const batch = candidates.slice(start, start + PAGE);
      // Across tenants: a key that is unknown here may be another tenant's live machine.
      const rows = await listMachinesByKey(
        deps.db,
        batch.map(({ ref }) => ref.machineKey),
      );
      const live = new Set(rows.filter((row) => isLiveMachine(row.status)).map((row) => row.machineKey));
      for (const { ref } of batch.filter((machine) => !live.has(machine.ref.machineKey))) {
        await this.#guard({ organizationId: tenant.organizationId, machineKey: ref.machineKey }, async () => {
          await destroyAndVerify(compute, ref);
          await withTenant(deps.db, tenant, (trx) =>
            appendAudit(trx, tenant, {
              at: deps.clock.now(),
              actorUserId: null,
              actorKind: 'system',
              action: 'cleanup.orphan_destroyed',
              targetType: 'machine',
              targetId: rows.find((row) => row.machineKey === ref.machineKey)?.id ?? null,
              outcome: 'ok',
              detail: { machineKey: ref.machineKey, profileId },
            }),
          );
          repairs.inc({ action: 'orphan_destroyed' });
          deps.log.warn({ ...tenant, machineKey: ref.machineKey }, 'destroyed an orphaned machine');
        });
      }
    }
  }
}

/** What log lines about a machine name. */
const named = ({ organizationId, sessionId, machineKey }: MachineRef) => ({
  organizationId,
  sessionId,
  machineKey,
});

/** Every item of a list that is paged by the last ID seen. */
async function* pages<T extends { id: string }>(
  load: (after: string | null) => Promise<T[]>,
): AsyncGenerator<T> {
  let after: string | null = null;
  for (;;) {
    const items: T[] = await load(after);
    yield* items;
    const last = items.at(-1);
    if (!last || items.length < PAGE) return;
    after = last.id;
  }
}
