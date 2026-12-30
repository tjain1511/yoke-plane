import type { Invitation, Role } from '@yoke/contracts';
import { err, ok, type Result } from '@yoke/domain';
import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newId } from '../values.ts';
import { listUserRefs } from './members.ts';
import { idCursor, type Page } from './page.ts';

const COLUMNS = ['id', 'email', 'role', 'status', 'invited_by', 'created_at', 'expires_at'] as const;

/** Newest first. A pending one that has run out by `now` is shown as expired. */
export async function listInvitations(
  trx: Trx,
  tenant: TenantScope,
  query: { id?: string; cursor?: string | undefined; limit: number; now: Date },
): Promise<Page<Invitation>> {
  let select = trx
    .selectFrom('invitations')
    .select(COLUMNS)
    .where('organization_id', '=', tenant.organizationId);
  if (query.id !== undefined) select = select.where('id', '=', query.id);
  if (query.cursor !== undefined) select = select.where('id', '<', idCursor(query.cursor));
  const rows = await select
    .orderBy('id', 'desc')
    .limit(query.limit + 1)
    .execute();
  const shown = rows.slice(0, query.limit);
  const users = await listUserRefs(
    trx,
    tenant,
    shown.map((row) => row.invited_by),
  );
  return {
    items: shown.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role,
      status: row.status === 'pending' && row.expires_at <= query.now ? 'expired' : row.status,
      invitedBy: users.get(row.invited_by) ?? null,
      createdAt: row.created_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
    })),
    nextCursor: rows.length > shown.length ? (shown.at(-1)?.id ?? null) : null,
  };
}

/** Refuses an address that a member already has, or that is invited already. */
export async function createInvitation(
  trx: Trx,
  ctx: TenantContext,
  input: { email: string; role: Role; expiresAt: Date; now: Date },
): Promise<Result<{ id: string }, 'already_member' | 'already_invited'>> {
  const member = await trx
    .selectFrom('memberships')
    .innerJoin('users', 'users.id', 'memberships.user_id')
    .select('users.id')
    .where('memberships.organization_id', '=', ctx.organizationId)
    .where('users.email', '=', input.email)
    .executeTakeFirst();
  if (member) return err('already_member');
  // Makes room for the new one: only one row for an address may be pending.
  await trx
    .updateTable('invitations')
    .set((eb) => ({ status: 'expired', resolved_at: eb.ref('expires_at') }))
    .where('organization_id', '=', ctx.organizationId)
    .where('email', '=', input.email)
    .where('status', '=', 'pending')
    .where('expires_at', '<=', input.now)
    .execute();
  const row = await trx
    .insertInto('invitations')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      email: input.email,
      role: input.role,
      status: 'pending',
      invited_by: ctx.userId,
      created_at: input.now,
      expires_at: input.expiresAt,
    })
    .onConflict((conflict) =>
      conflict.columns(['organization_id', 'email']).where('status', '=', 'pending').doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
  return row ? ok(row) : err('already_invited');
}

/** False when it is not pending any more, or has expired. */
export async function revokeInvitation(
  trx: Trx,
  ctx: TenantContext,
  { invitationId, now }: { invitationId: string; now: Date },
): Promise<boolean> {
  const { numUpdatedRows } = await trx
    .updateTable('invitations')
    .set({ status: 'revoked', resolved_at: now, resolved_by: ctx.userId })
    .where('organization_id', '=', ctx.organizationId)
    .where('id', '=', invitationId)
    .where('status', '=', 'pending')
    .where('expires_at', '>', now)
    .executeTakeFirstOrThrow();
  return numUpdatedRows > 0n;
}

export interface AcceptedInvitation extends TenantScope {
  invitationId: string;
  role: Role;
}

/**
 * Makes the user a member wherever this address was invited and the invitation has not expired. Cross-tenant: only call it with an
 * address that the identity provider verified for this user.
 */
export async function acceptInvitations(
  db: Db,
  { userId, email, now }: { userId: string; email: string; now: Date },
): Promise<AcceptedInvitation[]> {
  const { rows } = await sql<AcceptedInvitation>`
    select organization_id as "organizationId", invitation_id as "invitationId", role
    from accept_invitations(${userId}, ${email}, ${now})`.execute(db);
  return rows;
}
