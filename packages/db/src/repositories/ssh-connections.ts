import type { SshLogin } from '@yoke/contracts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId } from '../values.ts';
import type { StoredGrant } from './access-grants.ts';

/** How often whoever holds an SSH connection says that it is there. */
export const SSH_SEEN_EVERY_MS = 30_000;
/** One that was not heard of for longer is gone, with the api instance that held it. */
const GONE_AFTER_MS = 3 * SSH_SEEN_EVERY_MS;
const FINGERPRINT_END = 8;

const goneBefore = (now: Date) => new Date(now.getTime() - GONE_AFTER_MS);

/** Somebody logged in. Returns the ID of the connection. */
export async function addSshConnection(
  trx: Trx,
  tenant: TenantScope,
  { grantId, now }: { grantId: string; now: Date },
): Promise<string> {
  // Of instances that died, which could not do it themselves.
  await trx
    .deleteFrom('access_ssh_connections')
    .where('organization_id', '=', tenant.organizationId)
    .where('seen_at', '<', goneBefore(now))
    .execute();
  const id = newId();
  await trx
    .insertInto('access_ssh_connections')
    .values({ id, organization_id: tenant.organizationId, grant_id: grantId, opened_at: now, seen_at: now })
    .execute();
  return id;
}

export async function touchSshConnection(
  trx: Trx,
  tenant: TenantScope,
  { id, now }: { id: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('access_ssh_connections')
    .set({ seen_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .execute();
}

export async function removeSshConnection(trx: Trx, tenant: TenantScope, id: string): Promise<void> {
  await trx
    .deleteFrom('access_ssh_connections')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .execute();
}

/** How people log in with these grants, and how many connections each of them has now. */
export async function describeSshLogins(
  trx: Trx,
  tenant: TenantScope,
  { grants, now }: { grants: readonly StoredGrant[]; now: Date },
): Promise<Map<string, SshLogin>> {
  const logins = grants.filter(({ kind }) => kind === 'ssh');
  if (logins.length === 0) return new Map();
  const counts = await trx
    .selectFrom('access_ssh_connections')
    .select((eb) => ['grant_id', eb.fn.countAll<string>().as('open')])
    .where('organization_id', '=', tenant.organizationId)
    .where(
      'grant_id',
      'in',
      logins.map(({ id }) => id),
    )
    .where('seen_at', '>=', goneBefore(now))
    .groupBy('grant_id')
    .execute();
  const open = new Map(counts.map((row) => [row.grant_id, Number(row.open)]));
  const keyIds = logins.flatMap(({ sshKeyId }) => sshKeyId ?? []);
  const rows =
    keyIds.length === 0
      ? []
      : await trx
          .selectFrom('user_ssh_keys')
          .select(['id', 'name', 'fingerprint'])
          .where('id', 'in', keyIds)
          .execute();
  const keys = new Map(
    rows.map(({ id, name, fingerprint }) => [
      id,
      { name, fingerprintEnd: fingerprint.slice(-FINGERPRINT_END) },
    ]),
  );
  return new Map(
    logins.map(({ id, sshKeyId, endedAt }): [string, SshLogin] => [
      id,
      {
        by: sshKeyId === null ? 'name' : 'key',
        key: sshKeyId === null ? null : (keys.get(sshKeyId) ?? null),
        // What is being cut at this moment does not count any more.
        connections: endedAt === null ? (open.get(id) ?? 0) : 0,
      },
    ]),
  );
}
