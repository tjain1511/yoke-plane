import { isComputeError, type MachineObservation } from '@yoke/compute-adapters';
import {
  appendAudit,
  closeFinishedUsage,
  finishProfileRemoval,
  getMachine,
  getProviderProfile,
  getRemovalFacts,
  getRemovingProfile,
  listDeletingSessions,
  listLiveMachines,
  listMachinesByKey,
  listProviderProfileRefs,
  lockProviderProfileForRemoval,
  type MachineRef,
  type ProviderProfile,
  setRemovalError,
  type TenantScope,
  withTenant,
} from '@yoke/db';
import { isLiveMachine } from '@yoke/domain';
import { type ProviderCredentialValues, SecretUnavailableError } from '@yoke/secrets';
import { enqueue, type JobKind } from '../jobs/kinds.ts';
import { cleanupAlerts, reconcileErrors, repairs } from '../metrics.ts';
import {
  type Compute,
  computeFor,
  computeForProfile,
  destroyAndVerify,
  MachineStillListedError,
  observe,
} from './compute.ts';
import { type ControllerDeps, secondsBetween } from './deps.ts';
import { auditMachine, beginDestroy, markLost, withMachine } from './transitions.ts';

/** `<sessionId>:<generation>`. Anything else at a provider is not ours and is never touched. */
const MACHINE_KEY = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[1-9]\d*$/;
const PAGE = 200;
const MAX_ERROR_LENGTH = 500;

/** What a search for orphans left behind. */
interface Remains {
  /** Whether a machine without a live row is still too young to judge. */
  young: boolean;
  /** Why the first orphan that is still there could not be destroyed. */
  failure: { error: unknown } | null;
}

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
        this.#checkProfile(profile, profile.id),
      );
    }
    // Normally these jobs exist already. This covers one that was lost.
    for await (const session of pages((after) => listDeletingSessions(db, { after, limit: PAGE }))) {
      const tenant = { organizationId: session.organizationId };
      await this.#guard({ ...tenant, sessionId: session.id }, () =>
        withTenant(db, tenant, (trx) =>
          enqueue(trx, tenant, {
            ...{ kind: 'session.delete', key: session.id, payload: { sessionId: session.id } },
            runAt: this.#deps.clock.now(),
          }),
        ),
      );
    }
    await this.#guard({ subject: 'usage' }, async () => {
      const closed = await closeFinishedUsage(db);
      repairs.inc({ action: 'usage_closed' }, closed);
      if (closed > 0) this.#deps.log.warn({ closed }, 'closed usage records of machines that are gone');
    });
  }

  /** One machine or provider in trouble must not keep the others from being checked. Returns the trouble. */
  async #guard(
    subject: Record<string, string>,
    check: () => Promise<void>,
  ): Promise<{ error: unknown } | null> {
    try {
      await check();
      return null;
    } catch (error) {
      reconcileErrors.inc();
      this.#deps.log.error({ err: error, ...subject }, 'could not reconcile');
      return { error };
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

  async #enqueue(ref: MachineRef, kind: Exclude<JobKind, 'turn.dispatch' | 'session.delete'>): Promise<void> {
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

  async #checkProfile(tenant: TenantScope, profileId: string): Promise<void> {
    const deps = this.#deps;
    const { profile, removing } = await withTenant(deps.db, tenant, async (trx) => ({
      profile: await getProviderProfile(trx, tenant, profileId),
      // Read second: a delete between the two is then seen here.
      removing: await getRemovingProfile(trx, tenant, profileId),
    }));
    if (removing) {
      await this.#cleanUpRemoved(tenant, profileId, removing);
      return;
    }
    // One that never passed validation cannot have machines, and asking would only fail.
    if (!profile || profile.validatedAt === null) return;
    await this.#destroyOrphans(
      tenant,
      profileId,
      await computeForProfile(deps, tenant, profile, 'reconcile'),
    );
  }

  /**
   * Looks for machines wherever a deleted profile ever pointed, because they can only be found and
   * destroyed with its credentials. Takes those away once nothing can be left.
   */
  async #cleanUpRemoved(
    tenant: TenantScope,
    profileId: string,
    { versions, requestedAt }: { versions: ProviderProfile[]; requestedAt: Date },
  ): Promise<void> {
    const deps = this.#deps;
    // Taken before the providers are asked: what they said earlier than this does not count.
    const age = secondsBetween(requestedAt, deps.clock.now());
    const problems: string[] = [];
    let young = false;
    for (const version of distinctTargets(versions)) {
      const found = await this.#cleanUpVersion(tenant, version);
      if (found.problem !== null) problems.push(found.problem);
      if (found.young) young = true;
    }
    await withTenant(deps.db, tenant, async (trx) => {
      // Somebody else may have ended the removal meanwhile.
      if (!(await lockProviderProfileForRemoval(trx, tenant, profileId))) return;
      const [error = null] = problems;
      await setRemovalError(trx, tenant, { profileId, error });
      if (error !== null || young || age < deps.settings.reconcileGraceSeconds) return;
      // A delete is refused while there are any. If one is there all the same, it needs the credentials.
      if ((await getRemovalFacts(trx, tenant, profileId)).liveMachines > 0) return;

      const now = deps.clock.now();
      for (const secretId of await finishProfileRemoval(trx, tenant, { profileId, now })) {
        await deps.secrets.revoke(trx, tenant, secretId);
      }
      await appendAudit(trx, tenant, {
        at: now,
        actorUserId: null,
        actorKind: 'system',
        action: 'provider_profile.removed',
        targetType: 'provider_profile',
        targetId: profileId,
        outcome: 'ok',
        detail: { kind: versions[0]?.kind, name: versions[0]?.name },
      });
    });
  }

  async #cleanUpVersion(
    tenant: TenantScope,
    version: ProviderProfile,
  ): Promise<{ young: boolean; problem: string | null }> {
    const { organizationId } = tenant;
    let credentials: ProviderCredentialValues | undefined;
    let remains: Remains = { young: false, failure: null };
    const failure = await this.#guard({ organizationId, profileId: version.id }, async () => {
      const compute = await computeForProfile(this.#deps, tenant, version, 'reconcile');
      credentials = compute.ctx.credentials;
      remains = await this.#destroyOrphans(tenant, version.id, compute);
    });
    const trouble = failure ?? remains.failure;
    return { young: remains.young, problem: trouble && describeProblem(trouble.error, credentials) };
  }

  async #destroyOrphans(tenant: TenantScope, profileId: string, compute: Compute): Promise<Remains> {
    const deps = this.#deps;
    const remains: Remains = { young: false, failure: null };
    const candidates: (MachineObservation & { young: boolean })[] = [];
    for await (const machine of compute.adapter.list(compute.ctx)) {
      if (!MACHINE_KEY.test(machine.ref.machineKey)) continue;
      const age = secondsBetween(machine.createdAt, deps.clock.now());
      candidates.push({ ...machine, young: !(age >= deps.settings.reconcileGraceSeconds) });
    }
    for (let start = 0; start < candidates.length; start += PAGE) {
      const batch = candidates.slice(start, start + PAGE);
      // Across tenants: a key that is unknown here may be another tenant's live machine.
      const rows = await listMachinesByKey(
        deps.db,
        batch.map(({ ref }) => ref.machineKey),
      );
      const live = new Set(rows.filter((row) => isLiveMachine(row.status)).map((row) => row.machineKey));
      for (const { ref, young } of batch.filter((machine) => !live.has(machine.ref.machineKey))) {
        // A young machine may belong to a row this process has not seen, or be on its way out.
        if (young) {
          remains.young = true;
          continue;
        }
        const failure = await this.#guard(
          { organizationId: tenant.organizationId, machineKey: ref.machineKey },
          async () => {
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
          },
        );
        remains.failure ??= failure;
      }
    }
    return remains;
  }
}

/** One version for each place that a profile ever pointed at with success. */
function distinctTargets(versions: readonly ProviderProfile[]): ProviderProfile[] {
  const targets = new Map<string, ProviderProfile>();
  for (const version of versions) {
    // One that never passed validation cannot have machines, and asking would only fail.
    if (version.validatedAt === null) continue;
    const key = JSON.stringify([version.config, version.credentialSecretId]);
    if (!targets.has(key)) targets.set(key, version);
  }
  return [...targets.values()];
}

/**
 * For the people who wait for the removal. The text of an error that nobody foresaw is only in the log.
 * `credentials` is undefined when they could not be resolved.
 */
function describeProblem(error: unknown, credentials: ProviderCredentialValues | undefined): string {
  if (error instanceof SecretUnavailableError) {
    return `The stored credentials cannot be used: ${error.message}`;
  }
  if (!isComputeError(error) && !(error instanceof MachineStillListedError)) {
    return 'The cleanup failed unexpectedly. It will be tried again.';
  }
  // The longest first, in case one contains another.
  const values = Object.values(credentials ?? {})
    .filter((value) => value !== '')
    .sort((a, b) => b.length - a.length);
  return values
    .reduce((shown, value) => shown.replaceAll(value, '[redacted]'), error.message)
    .slice(0, MAX_ERROR_LENGTH);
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
