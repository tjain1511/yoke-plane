import type { Db } from './client.ts';
import { appendAudit } from './repositories/audit.ts';
import { dexSubject } from './seed.ts';
import { setTenant, type Trx } from './tenancy.ts';
import { newId } from './values.ts';

export interface Installation {
  /** The issuer of the bundled Dex, as ID tokens name it. */
  issuer: string;
  /** The `userID` in Dex's configuration. Also the ID of the user here, so that it survives a new address. */
  adminId: string;
  adminEmail: string;
  organization: { slug: string; name: string };
}

/**
 * Prepares an empty installation: its first organization with a project, owned by the administrator
 * that Dex knows. Later runs only follow a changed issuer or email address, and touch no roles. Needs
 * the owner's connection. Returns whether the organization is new.
 */
export function prepareInstallation(
  db: Db,
  { issuer, adminId, adminEmail, organization }: Installation,
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    await trx
      .insertInto('users')
      .values({ id: adminId, email: adminEmail, display_name: 'admin' })
      .onConflict((conflict) => conflict.column('id').doUpdateSet({ email: adminEmail }))
      .execute();
    await trx
      .insertInto('identities')
      .values({ id: newId(), user_id: adminId, issuer, subject: dexSubject(adminId) })
      .onConflict((conflict) => conflict.columns(['issuer', 'subject']).doNothing())
      .execute();
    const existing = await trx.selectFrom('organizations').select('id').limit(1).executeTakeFirst();
    if (existing) return false;
    await createOrganization(trx, organization, adminId);
    return true;
  });
}

async function createOrganization(
  trx: Trx,
  { slug, name }: Installation['organization'],
  ownerId: string,
): Promise<void> {
  const tenant = { organizationId: newId() };
  const organization_id = tenant.organizationId;
  await setTenant(trx, tenant);
  await trx.insertInto('organizations').values({ id: organization_id, slug, name }).execute();
  await trx
    .insertInto('memberships')
    .values({ id: newId(), organization_id, user_id: ownerId, role: 'owner' })
    .execute();
  await trx
    .insertInto('projects')
    .values({ id: newId(), organization_id, slug: 'default', name: 'Default project' })
    .execute();
  await appendAudit(trx, tenant, {
    at: new Date(),
    actorUserId: null,
    actorKind: 'system',
    action: 'organization.create',
    targetType: 'organization',
    targetId: organization_id,
    outcome: 'ok',
    detail: { ownerUserId: ownerId },
  });
}
