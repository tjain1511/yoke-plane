import type { SecretBindingMode, SecretDelivery, SecretSourceConfig } from '@yoke/contracts';
import { type BindingRule, err, ok, type Result } from '@yoke/domain';
import { type Selectable, sql } from 'kysely';
import type { Database } from '../schema.ts';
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
  { name, disabledAt }: { name?: string | undefined; disabledAt?: Date | null | undefined },
): Promise<Result<undefined, 'name_taken'>> {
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
  if (name !== undefined || disabledAt !== undefined) {
    await trx
      .updateTable('secret_sources')
      .set({
        ...(name !== undefined && { name: storableText(name) }),
        ...(disabledAt !== undefined && { disabled_at: disabledAt }),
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
    .set({ last_used_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', 'in', ids)
    .execute();
}

/** The personal sources of a member who leaves. Returns the secrets to revoke. */
export async function removePersonalSecretSources(
  trx: Trx,
  tenant: TenantScope,
  { userId, now }: { userId: string; now: Date },
): Promise<string[]> {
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

/**
 * The bindings that count for a session now: all of its scope, and the optional ones that it chose. Personal
 * ones only if they are of the owner of the session.
 */
export async function listSessionSecretBindings(
  trx: Trx,
  tenant: TenantScope,
  session: BindingSession,
): Promise<(SecretBinding & { chosen: boolean })[]> {
  const { projectId, ownerUserId: userId } = session;
  const bindings = await listSecretBindings(trx, tenant, { projectId, userId });
  if (bindings.length === 0) return [];
  const rows = await trx
    .selectFrom('session_secret_bindings')
    .select('binding_id')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', session.id)
    .execute();
  const chosen = new Set(rows.map(({ binding_id }) => binding_id));
  return bindings
    .filter(({ id, mode }) => mode === 'always' || chosen.has(id))
    .map((binding) => ({ ...binding, chosen: chosen.has(binding.id) }));
}

/** Replaces what the session chose. Lock the session, and check that it may choose every one. */
export async function setSessionSecretBindings(
  trx: Trx,
  ctx: TenantContext,
  input: { sessionId: string; bindingIds: readonly string[]; now: Date },
): Promise<void> {
  await trx
    .deleteFrom('session_secret_bindings')
    .where('organization_id', '=', ctx.organizationId)
    .where('session_id', '=', input.sessionId)
    .execute();
  if (input.bindingIds.length === 0) return;
  await trx
    .insertInto('session_secret_bindings')
    .values(
      input.bindingIds.map((bindingId) => ({
        organization_id: ctx.organizationId,
        session_id: input.sessionId,
        binding_id: bindingId,
        chosen_by: ctx.userId,
        chosen_at: input.now,
      })),
    )
    .execute();
}
