import type { Member, Role, UserRef } from '@yoke/contracts';
import { sql } from 'kysely';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { isoOrNull } from '../values.ts';
import { removeAwsSignIns } from './aws-sign-ins.ts';
import { removeConnectorHarnessSignIns } from './connector-harness.ts';
import { removeConnector } from './connectors.ts';
import { removePersonalSecretSources } from './secret-sources.ts';
import { databasePluginStore, removePlugin } from './plugins.ts';
import { databaseSkillStore, removeSkill } from './skills.ts';
import { idCursor, type Page } from './page.ts';
import { notifyRightsChange } from './rights-changes.ts';

/**
 * Names by user ID. `users` is not bound to an organization, so this goes through its memberships:
 * whoever is not a member is missing from the result.
 */
export async function listUserRefs(
  trx: Trx,
  tenant: TenantScope,
  userIds: readonly string[],
): Promise<Map<string, UserRef>> {
  if (userIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('memberships')
    .innerJoin('users', 'users.id', 'memberships.user_id')
    .select(['users.id', 'users.display_name', 'users.email'])
    .where('memberships.organization_id', '=', tenant.organizationId)
    .where('memberships.user_id', 'in', [...new Set(userIds)])
    .execute();
  return new Map(rows.map(({ id, display_name, email }) => [id, { id, displayName: display_name, email }]));
}

/** Every person, in the order of their membership IDs. The cursor is the last one's ID. */
export async function listMembers(
  trx: Trx,
  tenant: TenantScope,
  query: { userId?: string; cursor?: string | undefined; limit: number },
): Promise<Page<Member>> {
  let select = trx
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select((eb) => [
      'm.id as membershipId',
      'u.id',
      'u.display_name',
      'u.email',
      'm.role',
      'm.created_at',
      eb
        .selectFrom('sessions as s')
        .select((sessions) => sessions.fn.max('s.last_activity_at').as('at'))
        .where('s.organization_id', '=', tenant.organizationId)
        .whereRef('s.owner_user_id', '=', 'm.user_id')
        .as('last_active_at'),
    ])
    .where('m.organization_id', '=', tenant.organizationId)
    .where('u.service_organization_id', 'is', null);
  if (query.userId !== undefined) select = select.where('m.user_id', '=', query.userId);
  if (query.cursor !== undefined) select = select.where('m.id', '>', idCursor(query.cursor));
  const rows = await select
    .orderBy('m.id')
    .limit(query.limit + 1)
    .execute();
  const shown = rows.slice(0, query.limit);
  return {
    items: shown.map((row) => ({
      user: { id: row.id, displayName: row.display_name, email: row.email },
      role: row.role,
      joinedAt: row.created_at.toISOString(),
      lastActiveAt: isoOrNull(row.last_active_at),
    })),
    nextCursor: rows.length > shown.length ? (shown.at(-1)?.membershipId ?? null) : null,
  };
}

/**
 * Keeps the acting user a member until the transaction ends. A removal waits for it, and so finds
 * what was created here. False when they no longer are one. Take it before any session's lock.
 */
export async function holdMembership(trx: Trx, ctx: TenantContext): Promise<boolean> {
  const row = await trx
    .selectFrom('memberships')
    .select('id')
    .where('organization_id', '=', ctx.organizationId)
    .where('user_id', '=', ctx.userId)
    .forKeyShare()
    .executeTakeFirst();
  return row !== undefined;
}

/** Every person's role, locked until the transaction ends, so that the last admin stays the last. */
export async function lockMemberRoles(trx: Trx, tenant: TenantScope): Promise<Map<string, Role>> {
  const rows = await trx
    .selectFrom('memberships')
    .select(['user_id', 'role'])
    .where('organization_id', '=', tenant.organizationId)
    // A service token that may manage members does not make up for the last admin.
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('users as u')
            .select('u.id')
            .whereRef('u.id', '=', 'memberships.user_id')
            .where('u.service_organization_id', 'is not', null),
        ),
      ),
    )
    .orderBy('id')
    .forUpdate()
    .execute();
  return new Map(rows.map(({ user_id, role }) => [user_id, role]));
}

export async function setMemberRole(
  trx: Trx,
  tenant: TenantScope,
  { userId, role }: { userId: string; role: Role },
): Promise<void> {
  await trx
    .updateTable('memberships')
    .set({ role })
    .where('organization_id', '=', tenant.organizationId)
    .where('user_id', '=', userId)
    .execute();
  await notifyRightsChange(trx, tenant);
}

/** Takes access away. Their sessions in the browser stay, without this organization. */
export async function deleteMember(trx: Trx, tenant: TenantScope, userId: string): Promise<void> {
  await trx
    .deleteFrom('memberships')
    .where('organization_id', '=', tenant.organizationId)
    .where('user_id', '=', userId)
    .execute();
  await trx
    .updateTable('web_sessions')
    .set({ active_organization_id: null })
    .where('user_id', '=', userId)
    .where('active_organization_id', '=', tenant.organizationId)
    .execute();
  await notifyRightsChange(trx, tenant);
}

/**
 * Removes what only this user could use here: their API tokens, their connectors, their skills, their plugins, their
 * credentials for shared connectors, their harness accounts and their git accounts. Returns the secrets to revoke in the same transaction.
 */
export async function revokePersonalAccess(
  trx: Trx,
  tenant: TenantScope,
  { userId, now }: { userId: string; now: Date },
): Promise<string[]> {
  const connectors = await trx
    .selectFrom('connectors')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('owner_user_id', '=', userId)
    .where('removed_at', 'is', null)
    .execute();
  await trx
    .updateTable('api_tokens')
    .set({ revoked_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null)
    .execute();
  const secretIds = [
    ...(await removeAwsSignIns(trx, tenant, { userId })),
    ...(await removePersonalSecretSources(trx, tenant, { userId, now })),
    ...(await removeConnectorHarnessSignIns(trx, tenant, { userId })),
  ];
  for (const { id } of connectors) {
    secretIds.push(...(await removeConnector(trx, tenant, { connectorId: id, now })));
  }
  const skills = await trx
    .selectFrom('skills')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('owner_user_id', '=', userId)
    .where('removed_at', 'is', null)
    .execute();
  for (const { id } of skills) await removeSkill(trx, tenant, databaseSkillStore, { id, now });
  const plugins = await trx
    .selectFrom('plugins')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('owner_user_id', '=', userId)
    .where('removed_at', 'is', null)
    .execute();
  for (const { id } of plugins) await removePlugin(trx, tenant, databasePluginStore, { id, now });
  for (const [table, owner] of [
    ['connector_credentials', 'user_id'],
    ['harness_accounts', 'owner_user_id'],
    ['git_accounts', 'user_id'],
  ] as const) {
    const { rows } = await sql<{ secret_id: string }>`
      update ${sql.table(table)} set revoked_at = ${now}
      where organization_id = ${tenant.organizationId} and ${sql.ref(owner)} = ${userId}
        and revoked_at is null
      returning secret_id`.execute(trx);
    secretIds.push(...rows.map(({ secret_id }) => secret_id));
  }
  return secretIds;
}
