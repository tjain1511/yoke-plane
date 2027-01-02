import type { SecretBindingMode, SecretDelivery, SecretSourceConfig } from '@yoke/contracts';
import { type BindingRule, err, mayLeaveOut, ok, type Problem, type Result } from '@yoke/domain';
import { type Selectable, sql } from 'kysely';
import type { Database } from '../schema.ts';
import { notifyRightsChange } from './rights-changes.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newId, storableText, toJson } from '../values.ts';

/** Where secrets of sessions come from. */
export interface SecretSourceRecord {
  id: string;
  /** The member whose own it is. Null when administrators set it up. */
  ownerUserId: string | null;
  /** Null when every project can use it. */
  projectId: string | null;
  name: string;
  config: SecretSourceConfig;
  /** Null when it signs in with an identity token of the installation. */
  credentialSecretId: string | null;
  /** Grows with every configuration. */
  version: number;
  checkedAt: Date | null;
  problem: string | null;
  createdAt: Date;
  disabledAt: Date | null;
  /** When a turn read it for the last time. */
  lastUsedAt: Date | null;
  /** Whether turns refuse to start without it, unless the settings say otherwise. */
  required: boolean;
  /** Since when turns do not get it. Null when the last one did. */
  failure: (Problem & { since: Date }) | null;
}

const toSource = (row: Selectable<Database['secret_sources']>): SecretSourceRecord => ({
  id: row.id,
  ownerUserId: row.owner_user_id,
  projectId: row.project_id,
  name: row.name,
  config: row.config,
  credentialSecretId: row.credential_secret_id,
  version: row.version,
  checkedAt: row.checked_at,
  problem: row.problem,
  createdAt: row.created_at,
  disabledAt: row.disabled_at,
  lastUsedAt: row.last_used_at,
  required: row.required,
  failure:
    row.failing_since && row.failing_code && row.failing_problem !== null
      ? { since: row.failing_since, code: row.failing_code, reason: row.failing_problem }
      : null,
});

/** Sources and bindings of one organization change one at a time, so that checks between them hold. */
export async function lockSecretSources(trx: Trx, { organizationId }: TenantScope): Promise<void> {
  const name = `yoke.secret_sources:${organizationId}`;
  await sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`.execute(trx);
}

/** Refuses a name that is taken in the same scope. */
export async function createSecretSource(
  trx: Trx,
  ctx: TenantContext,
  input: {
    /** For the caller alone. */
    personal?: boolean;
    projectId: string | null;
    name: string;
    config: SecretSourceConfig;
    credentialSecretId: string | null;
    required?: boolean;
    now: Date;
  },
): Promise<Result<string, 'name_taken'>> {
  const row = await trx
    .insertInto('secret_sources')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      project_id: input.projectId,
      owner_user_id: input.personal ? ctx.userId : null,
      name: storableText(input.name),
      kind: input.config.kind,
      config: toJson(input.config),
      credential_secret_id: input.credentialSecretId,
      required: input.required ?? false,
      created_by: ctx.userId,
      created_at: input.now,
    })
    .onConflict((conflict) => conflict.doNothing())
    .returning('id')
    .executeTakeFirst();
  return row ? ok(row.id) : err('name_taken');
}

/** Those of the organization that were not removed, and the personal ones of one user, by name. */
export async function listSecretSources(
  trx: Trx,
  tenant: TenantScope,
  { id, userId }: { id?: string; userId: string | null },
): Promise<SecretSourceRecord[]> {
  const rows = await trx
    .selectFrom('secret_sources')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('removed_at', 'is', null)
    .where((eb) =>
      eb.or([
        eb('owner_user_id', 'is', null),
        ...(userId === null ? [] : [eb('owner_user_id', '=', userId)]),
      ]),
    )
    .$if(id !== undefined, (query) => query.where('id', '=', id ?? ''))
    .orderBy('name')
    .orderBy('id')
    .execute();
  return rows.map(toSource);
}

/** Refuses a name that another source of the same scope has. Hold `lockSecretSources`. */
export async function updateSecretSource(
  trx: Trx,
  tenant: TenantScope,
  source: Pick<SecretSourceRecord, 'id' | 'projectId' | 'ownerUserId'>,
  {
    name,
    disabledAt,
    required,
  }: {
    name?: string | undefined;
    disabledAt?: Date | null | undefined;
    required?: boolean | undefined;
  },
): Promise<Result<undefined, 'name_taken'>> {
  await notifyRightsChange(trx, tenant);
  if (name !== undefined) {
    const taken = await trx
      .selectFrom('secret_sources')
      .select('id')
      .where('organization_id', '=', tenant.organizationId)
      .where('project_id', 'is not distinct from', source.projectId)
      .where('owner_user_id', 'is not distinct from', source.ownerUserId)
      .where('name', '=', storableText(name))
      .where('id', '<>', source.id)
      .where('removed_at', 'is', null)
      .executeTakeFirst();
    if (taken) return err('name_taken');
  }
  if (name !== undefined || disabledAt !== undefined || required !== undefined) {
    await trx
      .updateTable('secret_sources')
      .set({
        ...(name !== undefined && { name: storableText(name) }),
        ...(disabledAt !== undefined && { disabled_at: disabledAt }),
        ...(required !== undefined && { required }),
      })
      .where('organization_id', '=', tenant.organizationId)
      .where('id', '=', source.id)
      .execute();
  }
  return ok(undefined);
}

/** For a configuration of the same kind. Forgets the last check, which was about the configuration before. Revoke the old credential. */
export async function replaceSecretSourceConfig(
  trx: Trx,
  tenant: TenantScope,
  input: { id: string; config: SecretSourceConfig; credentialSecretId: string | null },
): Promise<void> {
  await notifyRightsChange(trx, tenant);
  await trx
    .updateTable('secret_sources')
    .set((eb) => ({
      config: toJson(input.config),
      credential_secret_id: input.credentialSecretId,
      version: eb('version', '+', 1),
      checked_at: null,
      problem: null,
    }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', input.id)
    .execute();
}

/** Has no effect when the configuration changed since. */
export async function recordSecretSourceCheck(
  trx: Trx,
  tenant: TenantScope,
  input: { id: string; version: number; problem: string | null; now: Date },
): Promise<void> {
  await trx
    .updateTable('secret_sources')
    .set({ checked_at: input.now, problem: input.problem })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', input.id)
    .where('version', '=', input.version)
    .execute();
}

/** A turn got what it gives. */
export async function recordSecretSourceUse(
  trx: Trx,
  tenant: TenantScope,
  { ids, now }: { ids: readonly string[]; now: Date },
): Promise<void> {
  if (ids.length === 0) return;
  await trx
    .updateTable('secret_sources')
    .set({ last_used_at: now, failing_since: null, failing_code: null, failing_problem: null })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', 'in', ids)
    .execute();
}

/** Turns did not get it, since `now` unless it was known already. */
export async function recordSecretSourceFailure(
  trx: Trx,
  tenant: TenantScope,
  { id, code, reason, now }: Problem & { id: string; now: Date },
): Promise<void> {
  const problem = storableText(reason);
  await trx
    .updateTable('secret_sources')
    .set((eb) => ({
      failing_since: eb.fn.coalesce('failing_since', eb.val(now)),
      failing_code: code,
      failing_problem: problem,
    }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    // Most turns find what the one before found, and then there is no row to lock.
    .where((eb) =>
      eb.or([
        eb('failing_code', 'is distinct from', code),
        eb('failing_problem', 'is distinct from', problem),
      ]),
    )
    .execute();
}

/** They work again, or something changed about them so that nobody knows before the next turn. */
export async function clearSecretSourceFailures(
  trx: Trx,
  tenant: TenantScope,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  await trx
    .updateTable('secret_sources')
    .set({ failing_since: null, failing_code: null, failing_problem: null })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', 'in', ids)
    .where('failing_since', 'is not', null)
    .execute();
}

/** The personal sources of a member who leaves. Returns the secrets to revoke. */
export async function removePersonalSecretSources(
  trx: Trx,
  tenant: TenantScope,
  { userId, now }: { userId: string; now: Date },
): Promise<string[]> {
  await notifyRightsChange(trx, tenant);
  const sources = await listSecretSources(trx, tenant, { userId });
  const own = sources.filter(({ ownerUserId }) => ownerUserId === userId);
  for (const { id } of own) await removeSecretSource(trx, tenant, { id, now });
  return own.flatMap(({ credentialSecretId }) => credentialSecretId ?? []);
}

/** Ends its bindings too. Revoke its credential in the same transaction. */
export async function removeSecretSource(
  trx: Trx,
  tenant: TenantScope,
  { id, now }: { id: string; now: Date },
): Promise<void> {
  await notifyRightsChange(trx, tenant);
  for (const [table, column] of [
    ['secret_bindings', 'source_id'],
    ['secret_sources', 'id'],
  ] as const) {
    await sql`update ${sql.table(table)} set removed_at = ${now}
      where organization_id = ${tenant.organizationId} and ${sql.ref(column)} = ${id}
        and removed_at is null`.execute(trx);
  }
}

// ---------------------------------------------------------------- Bindings

export interface SecretBinding extends BindingRule {
  createdAt: Date;
  source: SecretSourceRecord;
}

/** What decides which bindings a session can have. */
export interface BindingSession {
  id: string;
  projectId: string;
  ownerUserId: string;
}

export async function createSecretBinding(
  trx: Trx,
  ctx: TenantContext,
  input: {
    sourceId: string;
    projectId: string | null;
    mode: SecretBindingMode;
    delivery: SecretDelivery;
    now: Date;
  },
): Promise<string> {
  await notifyRightsChange(trx, ctx);
  const id = newId();
  await trx
    .insertInto('secret_bindings')
    .values({
      id,
      organization_id: ctx.organizationId,
      source_id: input.sourceId,
      project_id: input.projectId,
      mode: input.mode,
      delivery: toJson(input.delivery),
      created_by: ctx.userId,
      created_at: input.now,
    })
    .execute();
  return id;
}

/**
 * Those that were not removed, oldest first. With `projectId`, those that count in that project. Of personal
 * sources only those of `userId`.
 */
export async function listSecretBindings(
  trx: Trx,
  tenant: TenantScope,
  { projectId, userId }: { projectId?: string; userId: string | null },
): Promise<SecretBinding[]> {
  const rows = await trx
    .selectFrom('secret_bindings')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('removed_at', 'is', null)
    .$if(projectId !== undefined, (query) =>
      query.where((eb) => eb.or([eb('project_id', 'is', null), eb('project_id', '=', projectId ?? '')])),
    )
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  const sources = new Map(
    (await listSecretSources(trx, tenant, { userId })).map((source) => [source.id, source]),
  );
  return rows.flatMap((row) => {
    const source = sources.get(row.source_id);
    if (!source) return [];
    return {
      id: row.id,
      sourceId: row.source_id,
      ownerUserId: source.ownerUserId,
      projectId: row.project_id,
      mode: row.mode,
      delivery: row.delivery,
      createdAt: row.created_at,
      source,
    };
  });
}

/** False when there is none, or not any more. */
export async function removeSecretBinding(
  trx: Trx,
  tenant: TenantScope,
  { id, now }: { id: string; now: Date },
): Promise<boolean> {
  await notifyRightsChange(trx, tenant);
  const row = await trx
    .updateTable('secret_bindings')
    .set({ removed_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .where('removed_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

export interface SessionSecretBinding extends SecretBinding {
  /** An optional one that the session has. */
  chosen: boolean;
}

/**
 * The bindings that count for a session now: all of its scope, and the optional ones that it chose. Personal
 * ones only if they are of the owner of the session.
 */
export const listSessionSecretBindings = async (
  trx: Trx,
  tenant: TenantScope,
  session: BindingSession,
): Promise<SessionSecretBinding[]> => (await splitSessionSecretBindings(trx, tenant, session)).counting;

/** As above, and those that the session left out. One that sessions need counts again. */
export async function splitSessionSecretBindings(
  trx: Trx,
  tenant: TenantScope,
  session: BindingSession,
): Promise<{ counting: SessionSecretBinding[]; leftOut: SecretBinding[] }> {
  const { projectId, ownerUserId: userId } = session;
  const bindings = await listSecretBindings(trx, tenant, { projectId, userId });
  if (bindings.length === 0) return { counting: [], leftOut: [] };
  const rows = await trx
    .selectFrom('session_secret_bindings')
    .select(['binding_id', 'left_out'])
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', session.id)
    .execute();
  const idsOf = (leftOut: boolean) =>
    new Set(rows.flatMap((row) => (row.left_out === leftOut ? row.binding_id : [])));
  const [chosen, without] = [idsOf(false), idsOf(true)];
  const isLeftOut = (binding: SecretBinding) =>
    without.has(binding.id) && mayLeaveOut(binding, binding.source.required);
  return {
    counting: bindings
      .filter((binding) => (binding.mode === 'always' ? !isLeftOut(binding) : chosen.has(binding.id)))
      .map((binding) => ({ ...binding, chosen: chosen.has(binding.id) })),
    leftOut: bindings.filter(isLeftOut),
  };
}

/** Replaces what the session chose and left out. Lock the session, and check that it may do so. */
export async function setSessionSecretBindings(
  trx: Trx,
  ctx: TenantContext,
  input: {
    sessionId: string;
    bindingIds: readonly string[];
    leftOutBindingIds: readonly string[];
    now: Date;
  },
): Promise<void> {
  await notifyRightsChange(trx, ctx);
  await trx
    .deleteFrom('session_secret_bindings')
    .where('organization_id', '=', ctx.organizationId)
    .where('session_id', '=', input.sessionId)
    .execute();
  const rows = [
    ...input.bindingIds.map((id) => ({ id, leftOut: false })),
    ...input.leftOutBindingIds.map((id) => ({ id, leftOut: true })),
  ];
  if (rows.length === 0) return;
  await trx
    .insertInto('session_secret_bindings')
    .values(
      rows.map(({ id, leftOut }) => ({
        organization_id: ctx.organizationId,
        session_id: input.sessionId,
        binding_id: id,
        left_out: leftOut,
        chosen_by: ctx.userId,
        chosen_at: input.now,
      })),
    )
    .execute();
}
