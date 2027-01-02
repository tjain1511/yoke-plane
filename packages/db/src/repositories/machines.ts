import type {
  AccessKind,
  ListeningPort,
  MachineBrowser,
  MachineServer,
  MachineSize,
  MachineStatus,
  MachineView,
} from '@yoke/contracts';
import { err, idleDeadline, lifetimeDeadline, ok, type Result } from '@yoke/domain';
import { type Selectable, sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database, JsonObject } from '../schema.ts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId, storableText, toJson } from '../values.ts';
import { notifyAccessChanged } from './access-grants.ts';
import { trackUsage } from './usage.ts';

/** One machine generation of a session. */
export interface Machine {
  id: string;
  sessionId: string;
  generation: number;
  profileVersionId: string;
  /** `<sessionId>:<generation>`, the key every provider resource carries. */
  machineKey: string;
  providerRef: JsonObject | null;
  status: MachineStatus;
  statusChangedAt: Date;
  working: boolean;
  /** When its runtime was last heard from. Null before that. */
  lastHeartbeatAt: Date | null;
  lifetimeDeadlineAt: Date;
  idleDeadlineAt: Date;
  harnessSessionRef: string | null;
  failure: string | null;
  /** What interactive access its runtime offers. Null when it never said so. */
  access: AccessKind[] | null;
  /** Which questions about its files its runtime answers (`WORKSPACE_VERSION`). Null: none. */
  workspace: number | null;
  /** What listens on it, as of its last report. */
  listening: ListeningPort[];
  /** Ports that the conversation has heard of. */
  announcedPorts: number[];
  /** Where terminals start, once it is known. */
  directory: string | null;
  /** What a person and the agent share on its desktop, as of its last report. */
  browser: MachineBrowser | null;
  /** MCP servers of its harness's own configuration, as the last turn found them. Null: none said so. */
  servers: MachineServer[] | null;
  /** As its provider gave it. Null: it does not exist yet, or the provider did not say. */
  size: MachineSize | null;
  /** Since when its runtime holds values of the session outside of turns. Null: it has none. */
  environmentAt: Date | null;
  /** Whether its runtime can hold them. Null: it never said so. */
  takesEnvironment: boolean | null;
  createdAt: Date;
  destroyedAt: Date | null;
  /** When its session gave it up for one at another provider. It no longer stands in the way of that. */
  supersededAt: Date | null;
}

/** What the cross-tenant loops see. Open `organizationId`'s tenant to do more. */
export type MachineRef = Pick<
  Machine,
  | 'id'
  | 'sessionId'
  | 'generation'
  | 'profileVersionId'
  | 'machineKey'
  | 'status'
  | 'statusChangedAt'
  | 'lifetimeDeadlineAt'
  | 'idleDeadlineAt'
> &
  TenantScope;

type Row = Selectable<Database['session_vms']>;

const toMachine = (row: Row): Machine => ({
  id: row.id,
  sessionId: row.session_id,
  generation: row.generation,
  profileVersionId: row.profile_version_id,
  machineKey: row.machine_key,
  providerRef: row.provider_ref,
  status: row.status,
  statusChangedAt: row.status_changed_at,
  working: row.working,
  lastHeartbeatAt: row.last_heartbeat_at,
  lifetimeDeadlineAt: row.lifetime_deadline_at,
  idleDeadlineAt: row.idle_deadline_at,
  harnessSessionRef: row.harness_session_ref,
  failure: row.failure,
  access: row.runtime_access,
  workspace: row.runtime_workspace,
  listening: row.listening_ports,
  announcedPorts: row.announced_ports,
  directory: row.work_directory,
  browser: row.browser,
  servers: row.mcp_servers,
  size: row.size,
  environmentAt: row.environment_at,
  takesEnvironment: row.runtime_environment,
  createdAt: row.created_at,
  destroyedAt: row.destroyed_at,
  supersededAt: row.superseded_at,
});

/** The next step of the clocks destroys this machine instead of pausing it. */
function willLoseWork(machine: Machine): boolean {
  switch (machine.status) {
    case 'pausing':
    case 'paused':
    case 'destroying':
      return true;
    case 'booting':
    case 'running':
    case 'resuming':
      return machine.lifetimeDeadlineAt <= machine.idleDeadlineAt;
    default:
      return false;
  }
}

export const toMachineView = (machine: Machine): MachineView => ({
  generation: machine.generation,
  status: machine.status,
  createdAt: machine.createdAt.toISOString(),
  lifetimeDeadlineAt: machine.lifetimeDeadlineAt.toISOString(),
  idleDeadlineAt: machine.idleDeadlineAt.toISOString(),
  working: machine.working,
  willLoseWork: willLoseWork(machine),
  failure: machine.failure,
  ...(machine.browser && { browser: machine.browser }),
  ...(machine.size && { size: machine.size }),
});

/**
 * Records the intent to run a new machine, in status `requested`. Both deadlines come from the
 * session's settings; nothing moves the lifetime deadline afterwards.
 */
export async function createMachineGeneration(
  trx: Trx,
  tenant: TenantScope,
  input: { sessionId: string; profileVersionId: string; now: Date },
): Promise<Result<Machine, 'live_machine_exists'>> {
  // The lock makes concurrent calls pick different generations. The unique index decides who wins.
  const session = await trx
    .selectFrom('sessions')
    .select(['idle_timeout_seconds', 'max_lifetime_seconds'])
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', input.sessionId)
    .forNoKeyUpdate()
    .executeTakeFirstOrThrow();
  const { latest } = await trx
    .selectFrom('session_vms')
    .select((eb) => eb.fn.max('generation').as('latest'))
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', input.sessionId)
    .executeTakeFirstOrThrow();
  // Null without earlier machines, although the type says number.
  const generation = ((latest as number | null) ?? 0) + 1;
  const row = await trx
    .insertInto('session_vms')
    .values({
      id: newId(),
      organization_id: tenant.organizationId,
      session_id: input.sessionId,
      generation,
      profile_version_id: input.profileVersionId,
      machine_key: `${input.sessionId}:${String(generation)}`,
      status: 'requested',
      status_changed_at: input.now,
      created_at: input.now,
      lifetime_deadline_at: lifetimeDeadline({
        createdAt: input.now,
        maxLifetimeSeconds: session.max_lifetime_seconds,
      }),
      idle_deadline_at: idleDeadline({
        lastActivityAt: input.now,
        idleTimeoutSeconds: session.idle_timeout_seconds,
      }),
    })
    // DO NOTHING instead of catching the violation, which would abort the caller's transaction.
    .onConflict((conflict) =>
      conflict
        .column('session_id')
        .where('status', 'not in', ['destroyed', 'failed'])
        .where('superseded_at', 'is', null)
        .doNothing(),
    )
    .returningAll()
    .executeTakeFirst();
  return row ? ok(toMachine(row)) : err('live_machine_exists');
}

export async function getMachine(
  trx: Trx,
  tenant: TenantScope,
  machineId: string,
): Promise<Machine | undefined> {
  const row = await trx
    .selectFrom('session_vms')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', machineId)
    .executeTakeFirst();
  return row && toMachine(row);
}

/** The newest machine of each session, live or not, keyed by session ID. */
export async function getCurrentMachines(
  trx: Trx,
  tenant: TenantScope,
  sessionIds: readonly string[],
): Promise<Map<string, Machine>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('session_vms')
    .distinctOn('session_id')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', 'in', sessionIds)
    .orderBy('session_id')
    .orderBy('generation', 'desc')
    .execute();
  return new Map(rows.map((row) => [row.session_id, toMachine(row)]));
}

/** The session's newest machine, live or not. */
export async function getCurrentMachine(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<Machine | undefined> {
  return (await getCurrentMachines(trx, tenant, [sessionId])).get(sessionId);
}

/**
 * Persists a status computed by `nextMachineStatus`. Fails when the machine is no longer in `from`.
 * A machine being destroyed is no longer working. Moving to `destroyed` also records when. Every
 * change of status goes through here, so the usage record follows it.
 */
export async function setMachineStatus(
  trx: Trx,
  tenant: TenantScope,
  change: { machineId: string; from: MachineStatus; to: MachineStatus; now: Date; failure?: string },
): Promise<Result<Machine, 'stale_status'>> {
  const row = await trx
    .updateTable('session_vms')
    .set({
      status: change.to,
      status_changed_at: change.now,
      failure: change.failure === undefined ? undefined : storableText(change.failure),
      ...((change.to === 'destroying' || change.to === 'destroyed') && { working: false }),
      ...(change.to === 'destroyed' && { destroyed_at: change.now }),
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', change.machineId)
    .where('status', '=', change.from)
    .returningAll()
    .executeTakeFirst();
  if (!row) return err('stale_status');
  await notifyAccessChanged(trx, row.session_id);
  await trackUsage(trx, tenant, { machineId: row.id, status: row.status, now: change.now });
  return ok(toMachine(row));
}

/**
 * Updates what may change without a status change. The lifetime deadline is not among it.
 * To move the idle deadline because of activity, use `touchSession`.
 */
export async function updateMachine(
  trx: Trx,
  tenant: TenantScope,
  machineId: string,
  patch: {
    working?: boolean;
    lastHeartbeatAt?: Date;
    idleDeadlineAt?: Date;
    providerRef?: JsonObject;
    harnessSessionRef?: string;
    access?: AccessKind[] | null;
    workspace?: number | null;
    listening?: ListeningPort[];
    announcedPorts?: number[];
    directory?: string;
    browser?: MachineBrowser;
    servers?: MachineServer[];
    size?: MachineSize;
    environmentAt?: Date | null;
    takesEnvironment?: boolean;
    /** Only for a machine in `destroying`. */
    supersededAt?: Date;
  },
): Promise<Machine | undefined> {
  if (Object.keys(patch).length === 0) return getMachine(trx, tenant, machineId);
  const row = await trx
    .updateTable('session_vms')
    .set({
      working: patch.working,
      last_heartbeat_at: patch.lastHeartbeatAt,
      idle_deadline_at: patch.idleDeadlineAt,
      provider_ref: patch.providerRef && toJson(patch.providerRef),
      harness_session_ref: patch.harnessSessionRef,
      runtime_access: patch.access,
      runtime_workspace: patch.workspace,
      listening_ports: patch.listening && JSON.stringify(patch.listening),
      announced_ports: patch.announcedPorts,
      work_directory: patch.directory,
      browser: patch.browser && toJson(patch.browser),
      mcp_servers: patch.servers && JSON.stringify(patch.servers),
      size: patch.size && toJson(patch.size),
      environment_at: patch.environmentAt,
      runtime_environment: patch.takesEnvironment,
      superseded_at: patch.supersededAt,
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', machineId)
    .returningAll()
    .executeTakeFirst();
  return row && toMachine(row);
}

type RefRow = Pick<
  Row,
  | 'id'
  | 'organization_id'
  | 'session_id'
  | 'generation'
  | 'profile_version_id'
  | 'machine_key'
  | 'status'
  | 'status_changed_at'
  | 'lifetime_deadline_at'
  | 'idle_deadline_at'
>;

const toRef = (row: RefRow): MachineRef => ({
  id: row.id,
  organizationId: row.organization_id,
  sessionId: row.session_id,
  generation: row.generation,
  profileVersionId: row.profile_version_id,
  machineKey: row.machine_key,
  status: row.status,
  statusChangedAt: row.status_changed_at,
  lifetimeDeadlineAt: row.lifetime_deadline_at,
  idleDeadlineAt: row.idle_deadline_at,
});

/** Cross-tenant, for the clock loop: running machines that are not working and passed their idle deadline. */
export async function listMachinesDueForPause(
  db: Db,
  { now, limit = 100 }: { now: Date; limit?: number },
): Promise<MachineRef[]> {
  const { rows } = await sql<RefRow>`select * from machines_idle_due(${now}, ${limit})`.execute(db);
  return rows.map(toRef);
}

/** Cross-tenant, for the clock loop: machines past their lifetime deadline. */
export async function listMachinesDueForDestroy(
  db: Db,
  { now, limit = 100 }: { now: Date; limit?: number },
): Promise<MachineRef[]> {
  const { rows } = await sql<RefRow>`select * from machines_lifetime_due(${now}, ${limit})`.execute(db);
  return rows.map(toRef);
}

/** Cross-tenant, for the clock loop: running machines whose runtime was not heard from after `since`. */
export async function listSilentMachines(
  db: Db,
  { since, limit = 100 }: { since: Date; limit?: number },
): Promise<MachineRef[]> {
  const { rows } = await sql<RefRow>`select * from machines_silent(${since}, ${limit})`.execute(db);
  return rows.map(toRef);
}

/** Cross-tenant, for the reconciler: every machine that may hold provider resources, ordered by ID. */
export async function listLiveMachines(
  db: Db,
  { after = null, limit = 500 }: { after?: string | null; limit?: number } = {},
): Promise<MachineRef[]> {
  const { rows } = await sql<RefRow>`select * from machines_live(${after}, ${limit})`.execute(db);
  return rows.map(toRef);
}

/** Cross-tenant, for the reconciler: the machines with these keys, in any status. */
export async function listMachinesByKey(db: Db, machineKeys: readonly string[]): Promise<MachineRef[]> {
  if (machineKeys.length === 0) return [];
  const { rows } = await sql<RefRow>`select * from machines_by_key(${machineKeys}::text[])`.execute(db);
  return rows.map(toRef);
}
