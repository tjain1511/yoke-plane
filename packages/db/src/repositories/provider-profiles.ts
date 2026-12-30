import type { ComputeKind, SessionProvider } from '@yoke/contracts';
import { err, ok, type Result } from '@yoke/domain';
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
  projectId: string | null;
  disabled: boolean;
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

const select = (trx: Trx, tenant: TenantScope) =>
  trx
    .selectFrom('provider_profiles as p')
    .innerJoin('provider_profile_versions as v', 'v.profile_id', 'p.id')
    .select([
      'p.id',
      'p.kind',
      'p.name',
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
    .where('p.organization_id', '=', tenant.organizationId);

/** Every profile at its current version, disabled ones included. */
export function listProviderProfiles(trx: Trx, tenant: TenantScope): Promise<ProviderProfile[]> {
  return select(trx, tenant).whereRef('v.version', '=', 'p.current_version').orderBy('p.name').execute();
}

/** What a session shows of its profile, by profile ID. */
export async function getProviderRefs(
  trx: Trx,
  tenant: TenantScope,
  profileIds: readonly string[],
): Promise<Map<string, SessionProvider>> {
  if (profileIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('provider_profiles')
    .select(['id', 'kind', 'name'])
    .where('organization_id', '=', tenant.organizationId)
    .where('id', 'in', [...new Set(profileIds)])
    .execute();
  return new Map(rows.map((row) => [row.id, row]));
}

/** One profile at its current version. */
export function getProviderProfile(
  trx: Trx,
  tenant: TenantScope,
  profileId: string,
): Promise<ProviderProfile | undefined> {
  return select(trx, tenant)
    .whereRef('v.version', '=', 'p.current_version')
    .where('p.id', '=', profileId)
    .executeTakeFirst();
}

/** One profile at each of its versions, newest first. Empty when it does not exist. */
export function listProviderProfileVersions(
  trx: Trx,
  tenant: TenantScope,
  profileId: string,
): Promise<ProviderProfile[]> {
  return select(trx, tenant).where('p.id', '=', profileId).orderBy('v.version', 'desc').execute();
}

/** The exact configuration a machine was launched with. */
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
  input: { kind: ComputeKind; name: string; now: Date },
): Promise<Result<{ id: string }, 'name_taken'>> {
  const row = await trx
    .insertInto('provider_profiles')
    .values({
      id: newId(),
      organization_id: tenant.organizationId,
      kind: input.kind,
      name: input.name,
      created_at: input.now,
      disabled_at: input.now,
    })
    .onConflict((conflict) => conflict.columns(['organization_id', 'name']).doNothing())
    .returning('id')
    .executeTakeFirst();
  return row ? ok(row) : err('name_taken');
}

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

/** Cross-tenant, for the reconciler: every profile, disabled ones included, ordered by ID. */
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
