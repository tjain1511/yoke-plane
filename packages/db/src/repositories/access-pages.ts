import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { hashToken, newToken } from '../tokens.ts';
import { newId } from '../values.ts';
import { getAccessGrant, type StoredGrant } from './access-grants.ts';

/** How much went through the connections of a page that are over. */
export interface AccessBytes {
  toMachine: number;
  fromMachine: number;
}

/** A page: open until somebody or something ends it. */
export async function createPageGrant(
  trx: Trx,
  ctx: TenantContext,
  input: {
    sessionId: string;
    machine: { id: string; generation: number };
    webSessionId: string;
    port: number;
    label: string | null;
    expiresAt: Date;
    now: Date;
  },
): Promise<StoredGrant> {
  const id = newId();
  await trx
    .insertInto('access_grants')
    .values({
      id,
      organization_id: ctx.organizationId,
      session_id: input.sessionId,
      session_vm_id: input.machine.id,
      generation: input.machine.generation,
      user_id: ctx.userId,
      web_session_id: input.webSessionId,
      kind: 'page',
      target_port: input.port,
      label: input.label,
      created_at: input.now,
      expires_at: input.expiresAt,
      // It has no socket of its own, so nobody gets a ticket for one.
      ticket_hash: hashToken(newToken()),
      ticket_expires_at: input.now,
      ticket_used_at: input.now,
    })
    .execute();
  return existing(await getAccessGrant(trx, ctx, id));
}

/** One connection of a page, whose near end is in this api instance. */
export async function createPageConnection(
  trx: Trx,
  tenant: TenantScope,
  { page, dialUrl, now }: { page: StoredGrant; dialUrl: string | null; now: Date },
): Promise<StoredGrant> {
  const id = newId();
  await trx
    .insertInto('access_grants')
    .values({
      id,
      organization_id: tenant.organizationId,
      session_id: page.sessionId,
      session_vm_id: page.machineId,
      generation: page.generation,
      user_id: page.userId,
      web_session_id: page.webSessionId,
      kind: 'port',
      target_port: page.port,
      page_grant_id: page.id,
      created_at: now,
      expires_at: page.expiresAt,
      ticket_hash: hashToken(newToken()),
      ticket_expires_at: now,
      ticket_used_at: now,
      dial_url: dialUrl,
    })
    .execute();
  return existing(await getAccessGrant(trx, tenant, id));
}

const existing = (grant: StoredGrant | undefined): StoredGrant => {
  if (!grant) throw new Error('unreachable');
  return grant;
};

/** Returns the only copy of a ticket that opens the page in one browser. */
export async function createPageTicket(
  trx: Trx,
  tenant: TenantScope,
  { grantId, expiresAt, now }: { grantId: string; expiresAt: Date; now: Date },
): Promise<string> {
  const ticket = newToken();
  await trx
    .insertInto('access_page_visits')
    .values({
      id: newId(),
      organization_id: tenant.organizationId,
      grant_id: grantId,
      ticket_hash: hashToken(ticket),
      ticket_expires_at: expiresAt,
      created_at: now,
    })
    .execute();
  return ticket;
}

/** Exchanges a ticket, once, for the only copy of a cookie. */
export async function takePageTicket(
  trx: Trx,
  tenant: TenantScope,
  { grantId, ticket, now }: { grantId: string; ticket: string; now: Date },
): Promise<string | undefined> {
  const grant = await getAccessGrant(trx, tenant, grantId);
  if (!grant || !isOpen(grant, now)) return undefined;
  const cookie = newToken();
  const { numUpdatedRows } = await trx
    .updateTable('access_page_visits')
    .set({ cookie_hash: hashToken(cookie) })
    .where('organization_id', '=', tenant.organizationId)
    .where('grant_id', '=', grantId)
    .where('ticket_hash', '=', hashToken(ticket))
    .where('cookie_hash', 'is', null)
    .where('ticket_expires_at', '>', now)
    .executeTakeFirst();
  return numUpdatedRows > 0n ? cookie : undefined;
}

/** The open page that a browser with this cookie may see. */
export async function findVisitedPage(
  trx: Trx,
  tenant: TenantScope,
  { grantId, cookie, now }: { grantId: string; cookie: string; now: Date },
): Promise<StoredGrant | undefined> {
  const visit = await trx
    .selectFrom('access_page_visits')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('grant_id', '=', grantId)
    .where('cookie_hash', '=', hashToken(cookie))
    .executeTakeFirst();
  const grant = visit && (await getAccessGrant(trx, tenant, grantId));
  return grant && isOpen(grant, now) ? grant : undefined;
}

const isOpen = ({ kind, endedAt, expiresAt }: StoredGrant, now: Date): boolean =>
  kind === 'page' && endedAt === null && expiresAt > now;

export async function addPageBytes(
  trx: Trx,
  tenant: TenantScope,
  { grantId, toMachine, fromMachine }: AccessBytes & { grantId: string },
): Promise<void> {
  await trx
    .updateTable('access_grants')
    .set((eb) => ({
      bytes_to_machine: eb('bytes_to_machine', '+', toMachine),
      bytes_from_machine: eb('bytes_from_machine', '+', fromMachine),
    }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', grantId)
    .execute();
}

export async function pageBytes(trx: Trx, tenant: TenantScope, grantId: string): Promise<AccessBytes> {
  const row = await trx
    .selectFrom('access_grants')
    .select(['bytes_to_machine as toMachine', 'bytes_from_machine as fromMachine'])
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', grantId)
    .executeTakeFirst();
  return row ?? { toMachine: 0, fromMachine: 0 };
}

/**
 * Cross-tenant: open pages that depend on `changed`, the ID of a grant, a session, a sign-in or an
 * organization, or all of them when it is empty.
 */
export async function listOpenPageGrants(
  db: Db,
  { changed = '', now, limit = 1_000 }: { changed?: string; now: Date; limit?: number },
): Promise<(TenantScope & { id: string })[]> {
  const { rows } = await sql<TenantScope & { id: string }>`
    select id, organization_id as "organizationId"
    from open_page_grants(${now}, ${changed === '' ? null : changed}::uuid, ${limit})`.execute(db);
  return rows;
}
