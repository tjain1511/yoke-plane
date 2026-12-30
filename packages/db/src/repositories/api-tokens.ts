import type { ApiTokenView, Me, Role, ServiceRole, TokenScope } from '@yoke/contracts';
import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newApiToken, parseApiToken } from '../tokens.ts';
import { isoOrNull, newId, storableText, toJson } from '../values.ts';
import { listUserRefs } from './members.ts';
import { notifyRightsChange } from './rights-changes.ts';

/** An API token with who acts through it, as they are now. */
export interface ApiToken {
  id: string;
  kind: ApiTokenView['kind'];
  organizationId: string;
  organizationSlug: string;
  user: Me['user'];
  /** The role its user has at this moment. */
  role: Role;
  scopes: TokenScope[];
  projectId: string | null;
}

export interface NewApiToken {
  name: string;
  scopes: readonly TokenScope[];
  projectId?: string | undefined;
  expiresAt: Date;
  now: Date;
}

/**
 * Returns the only copy of the token. `serviceRole` makes a service token, which gets an identity of
 * its own with that role; without it the token acts as the acting user.
 */
export async function createApiToken(
  trx: Trx,
  ctx: TenantContext,
  { serviceRole, ...input }: NewApiToken & { serviceRole?: ServiceRole },
): Promise<{ id: string; token: string }> {
  const id = newId();
  const { token, prefix, hash } = newApiToken();
  let userId = ctx.userId;
  if (serviceRole !== undefined) {
    userId = newId();
    await trx
      .insertInto('users')
      .values({
        id: userId,
        // Reserved by RFC 2606, so no identity provider can vouch for it.
        email: `${id}@service-token.invalid`,
        display_name: storableText(input.name),
        service_organization_id: ctx.organizationId,
      })
      .execute();
    await trx
      .insertInto('memberships')
      .values({ id: newId(), organization_id: ctx.organizationId, user_id: userId, role: serviceRole })
      .execute();
  }
  await trx
    .insertInto('api_tokens')
    .values({
      id,
      organization_id: ctx.organizationId,
      kind: serviceRole === undefined ? 'personal' : 'service',
      user_id: userId,
      name: storableText(input.name),
      prefix,
      token_hash: hash,
      scopes: toJson([...input.scopes]),
      project_id: input.projectId ?? null,
      created_by: ctx.userId,
      created_at: input.now,
      expires_at: input.expiresAt,
    })
    .execute();
  return { id, token };
}

/** Where a token belongs. Undefined when it is unknown, expired or revoked. */
export async function findApiToken(
  db: Db,
  { token, now }: { token: string; now: Date },
): Promise<(TenantScope & { tokenId: string }) | undefined> {
  const parsed = parseApiToken(token);
  if (!parsed) return undefined;
  const { rows } = await sql<TenantScope & { tokenId: string }>`
    select organization_id as "organizationId", token_id as "tokenId"
    from find_api_token(${parsed.prefix}, ${parsed.hash}, ${now})`.execute(db);
  return rows[0];
}

/** What a found token stands for now. Undefined when its user lost their access. */
export async function getApiToken(
  trx: Trx,
  tenant: TenantScope,
  tokenId: string,
): Promise<ApiToken | undefined> {
  const row = await trx
    .selectFrom('api_tokens as t')
    .innerJoin('users as u', 'u.id', 't.user_id')
    .innerJoin('organizations as o', 'o.id', 't.organization_id')
    .innerJoin('memberships as m', (join) =>
      join.onRef('m.user_id', '=', 't.user_id').onRef('m.organization_id', '=', 't.organization_id'),
    )
    .select(['t.id', 't.kind', 't.scopes', 't.project_id', 'u.email', 'u.display_name', 'm.role', 'o.slug'])
    .select('u.id as user_id')
    .where('t.organization_id', '=', tenant.organizationId)
    .where('t.id', '=', tokenId)
    .where('t.revoked_at', 'is', null)
    .where('u.disabled_at', 'is', null)
    .executeTakeFirst();
  return (
    row && {
      id: row.id,
      kind: row.kind,
      organizationId: tenant.organizationId,
      organizationSlug: row.slug,
      user: { id: row.user_id, email: row.email, displayName: row.display_name },
      role: row.role,
      scopes: row.scopes,
      projectId: row.project_id,
    }
  );
}

/** Notes that a token was used, at most once a minute. */
export async function touchApiToken(
  trx: Trx,
  tenant: TenantScope,
  { tokenId, now }: { tokenId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('api_tokens')
    .set({ last_used_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', tokenId)
    .where((eb) =>
      eb.or([eb('last_used_at', 'is', null), eb('last_used_at', '<', new Date(now.getTime() - 60_000))]),
    )
    .execute();
}

/** Newest first, revoked and expired ones included. */
export async function listApiTokens(
  trx: Trx,
  tenant: TenantScope,
  filter: { now: Date; id?: string; kind?: ApiTokenView['kind']; userId?: string },
): Promise<(ApiTokenView & { userId: string })[]> {
  let select = trx
    .selectFrom('api_tokens as t')
    .leftJoin('memberships as m', (join) =>
      join.onRef('m.user_id', '=', 't.user_id').onRef('m.organization_id', '=', 't.organization_id'),
    )
    .selectAll('t')
    .select('m.role')
    .where('t.organization_id', '=', tenant.organizationId);
  if (filter.id !== undefined) select = select.where('t.id', '=', filter.id);
  if (filter.kind !== undefined) select = select.where('t.kind', '=', filter.kind);
  if (filter.userId !== undefined) select = select.where('t.user_id', '=', filter.userId);
  const rows = await select.orderBy('t.id', 'desc').execute();
  const people = await listUserRefs(
    trx,
    tenant,
    rows.map((row) => row.created_by),
  );
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    organizationId: row.organization_id,
    name: row.name,
    prefix: `yk_${row.prefix}`,
    scopes: row.scopes,
    role: row.kind === 'service' && row.role !== null && row.role !== 'owner' ? row.role : null,
    projectId: row.project_id,
    status: row.revoked_at ? 'revoked' : row.expires_at <= filter.now ? 'expired' : 'active',
    createdBy: people.get(row.created_by) ?? null,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    lastUsedAt: isoOrNull(row.last_used_at),
    revokedAt: isoOrNull(row.revoked_at),
  }));
}

/** False when it was revoked before. */
export async function revokeApiToken(
  trx: Trx,
  tenant: TenantScope,
  { tokenId, now }: { tokenId: string; now: Date },
): Promise<boolean> {
  const { numUpdatedRows } = await trx
    .updateTable('api_tokens')
    .set({ revoked_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', tokenId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  if (numUpdatedRows > 0n) await notifyRightsChange(trx, tenant);
  return numUpdatedRows > 0n;
}
