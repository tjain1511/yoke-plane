import type { ComputeKind, SessionProvider } from '@yoke/contracts';
import { err, offersPause, ok, type RemovalFacts, type Result, SETTINGS } from '@yoke/domain';
import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { JsonObject } from '../schema.ts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId, toJson } from '../values.ts';
import type { SecretMetadata } from './secrets.ts';

/** The parts of a secret's metadata that views of its user show. */
export type CredentialInfo = Pick<
  SecretMetadata,
  'version' | 'fingerprint' | 'createdAt' | 'rotatedAt' | 'lastUsedAt'
>;

/** A provider profile at one version of its configuration. */
export interface ProviderProfile {
  id: string;
  kind: ComputeKind;
  name: string;
  note: string | null;
  projectId: string | null;
  disabled: boolean;
  /** Deleted, also while its provider is still being cleaned up. */
  removed: boolean;
  /** The version that new sessions get. */
  currentVersion: number;
  versionId: string;
  version: number;
  config: JsonObject;
  capabilities: JsonObject;
  credentialSecretId: string | null;
  createdAt: Date;
  /** When the version last passed a check. Null for a draft. */
  validatedAt: Date | null;
  checkedAt: Date | null;
  /** What the last check found. */
  problems: string[];
}

/** History included: every version of every profile, also of those that were deleted. */
const select = (trx: Trx, tenant: TenantScope) =>
  trx
    .selectFrom('provider_profiles as p')
    .innerJoin('provider_profile_versions as v', 'v.profile_id', 'p.id')
    .select([
      'p.id',
      'p.kind',
      'p.name',
      'p.note',
      'p.project_id as projectId',
      'p.current_version as currentVersion',
      'v.id as versionId',
      'v.version',
      'v.config',
      'v.capabilities',
      'v.credential_secret_id as credentialSecretId',
      'v.created_at as createdAt',
      'v.validated_at as validatedAt',
      'v.checked_at as checkedAt',
      'v.problems',
    ])
    .select((eb) => eb('p.disabled_at', 'is not', null).$castTo<boolean>().as('disabled'))
    .select((eb) =>
      eb
        .or([eb('p.removing_at', 'is not', null), eb('p.removed_at', 'is not', null)])
        .$castTo<boolean>()
        .as('removed'),
    )
    .where('p.organization_id', '=', tenant.organizationId);

/** Those that nobody deleted. */
const selectActive = (trx: Trx, tenant: TenantScope) =>
  select(trx, tenant).where('p.removing_at', 'is', null).where('p.removed_at', 'is', null);

/** Every profile at its current version, disabled ones included, deleted ones not. */
export function listProviderProfiles(trx: Trx, tenant: TenantScope): Promise<ProviderProfile[]> {
  return selectActive(trx, tenant)
    .whereRef('v.version', '=', 'p.current_version')
    .orderBy('p.name')
    .execute();
}

/** What a session shows of its profile, by profile ID. Also of a deleted one. */
export async function getProviderRefs(
  trx: Trx,
  tenant: TenantScope,
  profileIds: readonly string[],
): Promise<Map<string, SessionProvider>> {
  if (profileIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('provider_profiles as p')
    .innerJoin('provider_profile_versions as v', (join) =>
      join.onRef('v.profile_id', '=', 'p.id').onRef('v.version', '=', 'p.current_version'),
    )
    .select(['p.id', 'p.kind', 'p.name', 'v.capabilities'])
    .where('p.organization_id', '=', tenant.organizationId)
    .where('p.id', 'in', [...new Set(profileIds)])
    .execute();
  return new Map(
    rows.map(({ capabilities, ...profile }) => {
      const canPause = offersPause(capabilities);
      return [profile.id, { ...profile, ...(canPause !== null && { canPause }) }];
    }),
  );
}

/** One profile at its current version. Undefined when it was deleted. */
export function getProviderProfile(
  trx: Trx,
  tenant: TenantScope,
  profileId: string,
): Promise<ProviderProfile | undefined> {
  return selectActive(trx, tenant)
    .whereRef('v.version', '=', 'p.current_version')
    .where('p.id', '=', profileId)
    .executeTakeFirst();
}

/** One profile at each of its versions, newest first. Empty when it does not exist or was deleted. */
export function listProviderProfileVersions(
  trx: Trx,
  tenant: TenantScope,
  profileId: string,
): Promise<ProviderProfile[]> {
  return selectActive(trx, tenant).where('p.id', '=', profileId).orderBy('v.version', 'desc').execute();
}

/** The exact configuration a machine was launched with. Also of a deleted profile. */
export function getProviderProfileVersion(
  trx: Trx,
  tenant: TenantScope,
  versionId: string,
): Promise<ProviderProfile | undefined> {
  return select(trx, tenant).where('v.id', '=', versionId).executeTakeFirst();
}

/** Holds the profile's row until the transaction ends, so that its versions change one at a time. */
export async function lockProviderProfile(trx: Trx, tenant: TenantScope, profileId: string): Promise<void> {
  await trx
    .selectFrom('provider_profiles')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', profileId)
    .forNoKeyUpdate()
    .execute();
}

/** Creates a profile with version 1 as a draft. It is disabled until a version is enabled. */
export async function createProviderProfile(
  trx: Trx,
  tenant: TenantScope,
  input: { kind: ComputeKind; name: string; note?: string | null; now: Date },
): Promise<Result<{ id: string }, 'name_taken'>> {
  const row = await trx
    .insertInto('provider_profiles')
    .values({
      id: newId(),
      organization_id: tenant.organizationId,
      kind: input.kind,
      name: input.name,
      note: input.note ?? null,
      created_at: input.now,
      disabled_at: input.now,
    })
    .onConflict((conflict) =>
      conflict.columns(['organization_id', 'name']).where('removed_at', 'is', null).doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
  return row ? ok(row) : err('name_taken');
}

/**
 * Refuses a name that another profile has, also one that is removing. Lock the profile first. After a
 * refusal the transaction may be unable to go on, so end it.
 */
export async function renameProviderProfile(
  trx: Trx,
  tenant: TenantScope,
  { profileId, name }: { profileId: string; name: string },
): Promise<Result<undefined, 'name_taken'>> {
  try {
    await trx
      .updateTable('provider_profiles')
      .set({ name })
      .where('organization_id', '=', tenant.organizationId)
      .where('id', '=', profileId)
      .where('removing_at', 'is', null)
      .where('removed_at', 'is', null)
      .execute();
    return ok(undefined);
  } catch (error) {
    // Only the index can tell when two take the same name at once.
    if (error instanceof Error && 'code' in error && error.code === UNIQUE_VIOLATION)
      return err('name_taken');
    throw error;
  }
}

/** Null removes the note. Lock the profile first. */
export async function setProviderProfileNote(
  trx: Trx,
  tenant: TenantScope,
  { profileId, note }: { profileId: string; note: string | null },
): Promise<void> {
  await trx
    .updateTable('provider_profiles')
    .set({ note })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', profileId)
    .where('removing_at', 'is', null)
    .where('removed_at', 'is', null)
    .execute();
}

const UNIQUE_VIOLATION = '23505';

/** Adds the next version as a draft and returns its number. Lock an existing profile first. */
export async function addProviderProfileVersion(
  trx: Trx,
  tenant: TenantScope,
  input: { profileId: string; config: JsonObject; credentialSecretId: string | null; now: Date },
): Promise<number> {
  const { latest } = await trx
    .selectFrom('provider_profile_versions')
    .select((eb) => eb.fn.max('version').$castTo<number | null>().as('latest'))
    .where('organization_id', '=', tenant.organizationId)
    .where('profile_id', '=', input.profileId)
    .executeTakeFirstOrThrow();
  const version = (latest ?? 0) + 1;
  await trx
    .insertInto('provider_profile_versions')
    .values({
      id: newId(),
      organization_id: tenant.organizationId,
      profile_id: input.profileId,
      version,
      config: toJson(input.config),
      capabilities: toJson({}),
      problems: toJson([]),
      credential_secret_id: input.credentialSecretId,
      created_at: input.now,
    })
    .execute();
  return version;
}

/** Stores the result of a check. `capabilities` replaces the snapshot of the last passed one. */
export async function recordProfileCheck(
  trx: Trx,
  tenant: TenantScope,
  check: { versionId: string; problems: string[]; capabilities?: JsonObject; now: Date },
): Promise<void> {
  await trx
    .updateTable('provider_profile_versions')
    .set({
      checked_at: check.now,
      problems: toJson(check.problems),
      ...(check.capabilities && { capabilities: toJson(check.capabilities) }),
      ...(check.problems.length === 0 && { validated_at: check.now }),
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', check.versionId)
    .execute();
}

/** Makes `version` the one that new sessions get. The caller checks that it is valid. */
export async function enableProviderProfile(
  trx: Trx,
  tenant: TenantScope,
  { profileId, version }: { profileId: string; version: number },
): Promise<void> {
  await trx
    .updateTable('provider_profiles')
    .set({ current_version: version, disabled_at: null })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', profileId)
    .execute();
}

/** Keeps new sessions away. Machines that exist are not affected. Idempotent. */
export async function disableProviderProfile(
  trx: Trx,
  tenant: TenantScope,
  { profileId, now }: { profileId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('provider_profiles')
    .set({ disabled_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', profileId)
    .where('disabled_at', 'is', null)
    .execute();
}

/**
 * Gives every earlier version the credential of `version`, so that machines launched with them can
 * still be managed once the old credential ends. Returns the secrets that no version uses any more.
 */
export async function shareCredentialWithEarlierVersions(
  trx: Trx,
  tenant: TenantScope,
  { profileId, version, secretId }: { profileId: string; version: number; secretId: string },
): Promise<string[]> {
  const versions = await trx
    .selectFrom('provider_profile_versions')
    .select(['id', 'version', 'credential_secret_id as secretId'])
    .where('organization_id', '=', tenant.organizationId)
    .where('profile_id', '=', profileId)
    .execute();
  const earlier = versions.filter((other) => other.version < version && other.secretId !== secretId);
  if (earlier.length === 0) return [];
  await trx
    .updateTable('provider_profile_versions')
    .set({ credential_secret_id: secretId })
    .where('organization_id', '=', tenant.organizationId)
    .where(
      'id',
      'in',
      earlier.map(({ id }) => id),
    )
    .execute();
  const later = versions.filter((other) => other.version >= version).map((other) => other.secretId);
  const replaced = new Set(earlier.flatMap((other) => (other.secretId === null ? [] : [other.secretId])));
  return [...replaced].filter((id) => !later.includes(id));
}

/** Cross-tenant, for the reconciler: every profile that was not removed, disabled and removing ones included, ordered by ID. */
export async function listProviderProfileRefs(
  db: Db,
  { after = null, limit = 500 }: { after?: string | null; limit?: number } = {},
): Promise<(TenantScope & { id: string })[]> {
  const { rows } = await sql<TenantScope & { id: string }>`
    select id, organization_id as "organizationId" from provider_profile_refs(${after}, ${limit})`.execute(
    db,
  );
  return rows;
}

/**
 * Holds the profile against everything that would refer to it, until the transaction ends. Read what
 * the removal depends on afterwards. False when it is gone or removed; one that is removing counts.
 */
export async function lockProviderProfileForRemoval(
  trx: Trx,
  tenant: TenantScope,
  profileId: string,
): Promise<boolean> {
  const row = await trx
    .selectFrom('provider_profiles')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', profileId)
    .where('removed_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Keeps the profile from being deleted until the transaction ends. Call it before writing something
 * that refers to the profile. False when it is gone or was deleted.
 */
export async function shareProviderProfile(
  trx: Trx,
  tenant: TenantScope,
  profileId: string,
): Promise<boolean> {
  const row = await trx
    .selectFrom('provider_profiles')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', profileId)
    .where('removing_at', 'is', null)
    .where('removed_at', 'is', null)
    .forShare()
    .executeTakeFirst();
  return row !== undefined;
}

/** What `decideRemoval` needs. Call `lockProviderProfileForRemoval` and `lockSettings` first. */
export async function getRemovalFacts(
  trx: Trx,
  tenant: TenantScope,
  profileId: string,
): Promise<RemovalFacts> {
  const { organizationId } = tenant;
  const { rows } = await sql<Omit<RemovalFacts, 'webhooks' | 'settings'>>`
    with machine as (
      select vm.status from session_vms vm
        join provider_profile_versions v on v.id = vm.profile_version_id
      where vm.organization_id = ${organizationId} and v.profile_id = ${profileId}
    ), session as (
      select id from sessions
      where organization_id = ${organizationId} and provider_profile_id = ${profileId}
    )
    select
      (select count(*)::integer from machine where status not in ('destroyed', 'failed')) as "liveMachines",
      (select count(*)::integer from turns t join session s on s.id = t.session_id
        where t.status in ('queued', 'dispatched', 'running', 'awaiting_approval')) as "openTurns",
      exists (select from machine) as "everHadMachine",
      (
        exists (select from machine) or exists (select from session)
        or exists (select from usage_records
          where organization_id = ${organizationId} and provider_profile_id = ${profileId})
        or exists (select from turn_model_usage
          where organization_id = ${organizationId} and provider_profile_id = ${profileId})
        or exists (select from webhook_endpoints
          where organization_id = ${organizationId} and provider_profile_id = ${profileId})
      ) as referenced`.execute(trx);
  const [counted] = rows;
  if (!counted) throw new Error('a query without a condition returned no row');

  const webhooks = await trx
    .selectFrom('webhook_endpoints')
    .select('name')
    .where('organization_id', '=', organizationId)
    .where('provider_profile_id', '=', profileId)
    .where('removed_at', 'is', null)
    .orderBy('name')
    .execute();
  const settings = await trx
    .selectFrom('settings_values as s')
    .leftJoin('projects as p', (join) =>
      join.onRef('p.id', '=', 's.scope_id').onRef('p.organization_id', '=', 's.organization_id'),
    )
    .select(['s.key', 'p.name as project'])
    .where('s.organization_id', '=', organizationId)
    .where('s.key', 'in', PROFILE_SETTINGS)
    .where('s.has_value', '=', true)
    // True for the ID itself and for a list with it. As a uuid first: the caller's may be in capitals.
    .where(sql<boolean>`s.value @> to_jsonb(${profileId}::uuid::text)`)
    .orderBy('s.scope')
    .orderBy('p.name')
    .orderBy('s.key')
    .execute();
  return {
    ...counted,
    webhooks: webhooks.map(({ name }) => name),
    settings: settings.map(({ key, project }) => {
      const { title } = SETTINGS[key as (typeof PROFILE_SETTINGS)[number]];
      return `${title} (${project === null ? 'organization' : `project ${project}`})`;
    }),
  };
}

const PROFILE_SETTINGS = ['provider.allowedProfileIds', 'provider.defaultProfileId'] as const;

/** Takes the profile away from everybody but the reconciler, which cleans up. Idempotent. */
export async function beginProfileRemoval(
  trx: Trx,
  tenant: TenantScope,
  { profileId, now }: { profileId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('provider_profiles')
    .set((eb) => ({ removing_at: now, disabled_at: eb.fn.coalesce('disabled_at', eb.val(now)) }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', profileId)
    .where('removing_at', 'is', null)
    .where('removed_at', 'is', null)
    .execute();
}

/**
 * Leaves the profile to the history, whether or not its removal had begun. Returns the secrets of all
 * its versions, for the caller to revoke. Idempotent.
 */
export async function finishProfileRemoval(
  trx: Trx,
  tenant: TenantScope,
  { profileId, now }: { profileId: string; now: Date },
): Promise<string[]> {
  await trx
    .updateTable('provider_profiles')
    .set((eb) => ({
      removing_at: eb.fn.coalesce('removing_at', eb.val(now)),
      disabled_at: eb.fn.coalesce('disabled_at', eb.val(now)),
      removed_at: now,
      removal_error: null,
    }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', profileId)
    .where('removed_at', 'is', null)
    .execute();
  const rows = await trx
    .selectFrom('provider_profile_versions')
    .select('credential_secret_id as secretId')
    .where('organization_id', '=', tenant.organizationId)
    .where('profile_id', '=', profileId)
    .execute();
  return distinctSecrets(rows);
}

/**
 * Deletes a profile that nothing refers to, with its versions. Returns their secrets, for the caller to
 * revoke.
 */
export async function eraseProviderProfile(
  trx: Trx,
  tenant: TenantScope,
  profileId: string,
): Promise<string[]> {
  const rows = await trx
    .deleteFrom('provider_profile_versions')
    .where('organization_id', '=', tenant.organizationId)
    .where('profile_id', '=', profileId)
    .returning('credential_secret_id as secretId')
    .execute();
  await trx
    .deleteFrom('provider_profiles')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', profileId)
    .execute();
  return distinctSecrets(rows);
}

const distinctSecrets = (rows: readonly { secretId: string | null }[]): string[] => [
  ...new Set(rows.flatMap(({ secretId }) => secretId ?? [])),
];

/** Says why a removal cannot finish yet, or that nothing is wrong. `error` must not contain a secret. */
export async function setRemovalError(
  trx: Trx,
  tenant: TenantScope,
  { profileId, error }: { profileId: string; error: string | null },
): Promise<void> {
  await trx
    .updateTable('provider_profiles')
    .set({ removal_error: error })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', profileId)
    .where('removing_at', 'is not', null)
    .where('removed_at', 'is', null)
    .execute();
}

/** A deleted profile whose provider is still being cleaned up. */
export interface RemovingProfile extends SessionProvider {
  /** Why the cleanup cannot finish yet. */
  error: string | null;
  requestedAt: Date;
  /** See `hasReplacedCredentials`. */
  credentialsReplaced: boolean;
}

export async function listRemovingProfiles(trx: Trx, tenant: TenantScope): Promise<RemovingProfile[]> {
  const rows = await trx
    .selectFrom('provider_profiles')
    .select(['id', 'kind', 'name', 'removal_error as error'])
    .select((eb) => eb.ref('removing_at').$notNull().as('requestedAt'))
    .where('organization_id', '=', tenant.organizationId)
    .where('removing_at', 'is not', null)
    .where('removed_at', 'is', null)
    .orderBy('name')
    .execute();
  const profiles: RemovingProfile[] = [];
  for (const row of rows) {
    profiles.push({ ...row, credentialsReplaced: await hasReplacedCredentials(trx, tenant, row.id) });
  }
  return profiles;
}

/** What the cleanup needs. Undefined unless the profile is removing. */
export async function getRemovingProfile(
  trx: Trx,
  tenant: TenantScope,
  profileId: string,
): Promise<{ versions: ProviderProfile[]; requestedAt: Date } | undefined> {
  const row = await trx
    .selectFrom('provider_profiles')
    .select('removing_at')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', profileId)
    .where('removed_at', 'is', null)
    .executeTakeFirst();
  if (!row?.removing_at) return undefined;
  const versions = await select(trx, tenant)
    .where('p.id', '=', profileId)
    .orderBy('v.version', 'desc')
    .execute();
  return { versions, requestedAt: row.removing_at };
}

/**
 * Whether earlier versions ever got the credential of a later one. If that was of another account at
 * the provider, machines left in the old account cannot be found.
 */
export async function hasReplacedCredentials(
  trx: Trx,
  tenant: TenantScope,
  profileId: string,
): Promise<boolean> {
  const row = await trx
    .selectFrom('audit_log')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('target_type', '=', 'provider_profile')
    // Text, as the request had it, so either may be in capitals.
    .where(sql<boolean>`lower(target_id) = lower(${profileId})`)
    .where('action', '=', 'provider_profile.rotate_credentials')
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}
