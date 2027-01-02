import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { hashToken, newNamePart, newToken } from '../tokens.ts';
import { newId } from '../values.ts';
import {
  getAccessGrant,
  listOpenAccessGrants,
  notifyAccessChanged,
  type StoredGrant,
} from './access-grants.ts';

/** How much went through the connections of a shared grant that are over. */
export interface AccessBytes {
  toMachine: number;
  fromMachine: number;
}

interface NewShare {
  sessionId: string;
  machine: { id: string; generation: number };
  webSessionId: string | null;
  expiresAt: Date;
  now: Date;
}
const shareRow = (ctx: TenantContext, input: NewShare) => ({
  id: newId(),
  organization_id: ctx.organizationId,
  session_id: input.sessionId,
  session_vm_id: input.machine.id,
  generation: input.machine.generation,
  user_id: ctx.userId,
  web_session_id: input.webSessionId,
  created_at: input.now,
  expires_at: input.expiresAt,
  // It has no socket of its own, so the ticket for one counts as used.
  ticket_expires_at: input.now,
  ticket_used_at: input.now,
});

/** A page: open until somebody or something ends it. The same port of a session gets its last name again. */
export async function createPageGrant(
  trx: Trx,
  ctx: TenantContext,
  input: NewShare & {
    port: number;
    label: string | null;
    isPublic: boolean;
    followsServer: boolean;
    serverGoneAt: Date | null;
  },
): Promise<StoredGrant> {
  const last = await trx
    .selectFrom('access_grants')
    .select('page_name')
    .where('organization_id', '=', ctx.organizationId)
    .where('session_id', '=', input.sessionId)
    .where('kind', '=', 'page')
    .where('target_port', '=', input.port)
    .where('page_name', 'is not', null)
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  const row = shareRow(ctx, input);
  await trx
    .insertInto('access_grants')
    .values({
      ...row,
      kind: 'page',
      target_port: input.port,
      label: input.label,
      is_public: input.isPublic,
      follows_server: input.followsServer,
      server_gone_at: input.serverGoneAt,
      page_name: last?.page_name ?? `${String(input.port)}-${newNamePart(16)}`,
      ticket_hash: hashToken(newToken()),
    })
    .execute();
  if (input.serverGoneAt) await notifyAccessChanged(trx, row.id);
  return existing(await getAccessGrant(trx, ctx, row.id));
}

/** The pages of a machine that nobody has ended yet, oldest first. */
export async function listPagesOfMachine(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, machineId, now }: { sessionId: string; machineId: string; now: Date },
): Promise<StoredGrant[]> {
  const open = await listOpenAccessGrants(trx, tenant, { sessionId, now });
  return open.filter((grant) => grant.kind === 'page' && grant.machineId === machineId);
}

/** Its server went, or came back (null). Tells every api instance, which ends the page when it is time. */
export async function setServerGoneAt(
  trx: Trx,
  tenant: TenantScope,
  { grantId, goneAt }: { grantId: string; goneAt: Date | null },
): Promise<void> {
  await trx
    .updateTable('access_grants')
    .set({ server_gone_at: goneAt })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', grantId)
    .where('kind', '=', 'page')
    .where('ended_at', 'is', null)
    .execute();
  await notifyAccessChanged(trx, grantId);
}

/** Pages of a session whose time is over and which nobody has ended yet. They still hold their names. */
export async function listOverduePages(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, now }: { sessionId: string; now: Date },
): Promise<string[]> {
  const rows = await trx
    .selectFrom('access_grants')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('kind', '=', 'page')
    .where('ended_at', 'is', null)
    .where('expires_at', '<=', now)
    .execute();
  return rows.map(({ id }) => id);
}

/** A way in for SSH. `login` is the only copy of the name to log in with, unless a key does that. */
export async function createSshGrant(
  trx: Trx,
  ctx: TenantContext,
  input: NewShare & { sshKeyId: string | null },
): Promise<{ grant: StoredGrant; login: string }> {
  const login = `y-${newNamePart(32)}`;
  const row = shareRow(ctx, input);
  await trx
    .insertInto('access_grants')
    // Nobody ever hears the name of one that belongs to a key.
    .values({ ...row, kind: 'ssh', ssh_key_id: input.sshKeyId, ticket_hash: hashToken(login) })
    .execute();
  return { grant: existing(await getAccessGrant(trx, ctx, row.id)), login };
}

/** One connection of a page or of an SSH login, whose near end is in this api instance. */
export async function createSharedConnection(
  trx: Trx,
  tenant: TenantScope,
  input: {
    parent: StoredGrant;
    kind: 'port' | 'exec';
    port: number | null;
    /** Of who looks at a page. By default the one of the parent. */
    webSessionId?: string;
    dialUrl: string | null;
    now: Date;
  },
): Promise<StoredGrant> {
  const { parent, dialUrl, now } = input;
  const id = newId();
  await trx
    .insertInto('access_grants')
    .values({
      id,
      organization_id: tenant.organizationId,
      session_id: parent.sessionId,
      session_vm_id: parent.machineId,
      generation: parent.generation,
      user_id: parent.userId,
      web_session_id: input.webSessionId ?? parent.webSessionId,
      ssh_key_id: parent.sshKeyId,
      kind: input.kind,
      target_port: input.port,
      page_grant_id: parent.id,
      created_at: now,
      expires_at: parent.expiresAt,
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

/** Undefined when it is over. Tells whoever holds a connection of it. */
export async function setPagePublic(
  trx: Trx,
  tenant: TenantScope,
  { grantId, isPublic }: { grantId: string; isPublic: boolean },
): Promise<StoredGrant | undefined> {
  const { numUpdatedRows } = await trx
    .updateTable('access_grants')
    .set({ is_public: isPublic })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', grantId)
    .where('kind', '=', 'page')
    .where('ended_at', 'is', null)
    .executeTakeFirst();
  if (numUpdatedRows === 0n) return undefined;
  await notifyAccessChanged(trx, grantId);
  return getAccessGrant(trx, tenant, grantId);
}

/** Who looks at a page, in which sign-in. */
export interface PageVisitor {
  userId: string;
  webSessionId: string;
}

/** Returns the only copy of a ticket that opens the page in one browser. */
export async function createPageTicket(
  trx: Trx,
  tenant: TenantScope,
  { grantId, visitor, expiresAt, now }: { grantId: string; visitor: PageVisitor; expiresAt: Date; now: Date },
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
      user_id: visitor.userId,
      web_session_id: visitor.webSessionId,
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

/** Whose browser this cookie was given to. */
export async function findPageVisitor(
  trx: Trx,
  tenant: TenantScope,
  { grantId, cookie }: { grantId: string; cookie: string },
): Promise<PageVisitor | undefined> {
  const visit = await trx
    .selectFrom('access_page_visits')
    .select(['user_id', 'web_session_id'])
    .where('organization_id', '=', tenant.organizationId)
    .where('grant_id', '=', grantId)
    .where('cookie_hash', '=', hashToken(cookie))
    .executeTakeFirst();
  if (!visit?.user_id || !visit.web_session_id) return undefined;
  return { userId: visit.user_id, webSessionId: visit.web_session_id };
}

const isOpen = ({ kind, endedAt, expiresAt }: StoredGrant, now: Date): boolean =>
  kind === 'page' && endedAt === null && expiresAt > now;

export async function addSharedBytes(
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

export async function sharedBytes(trx: Trx, tenant: TenantScope, grantId: string): Promise<AccessBytes> {
  const row = await trx
    .selectFrom('access_grants')
    .select(['bytes_to_machine as toMachine', 'bytes_from_machine as fromMachine'])
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', grantId)
    .executeTakeFirst();
  return row ?? { toMachine: 0, fromMachine: 0 };
}

/** A grant and the organization it belongs to. */
export type GrantPlace = TenantScope & { id: string };

/**
 * Cross-tenant: open pages and SSH grants that depend on `changed`, the ID of a grant, a session, a sign-in
 * or an organization, or all of them when it is empty.
 */
export async function listOpenSharedGrants(
  db: Db,
  { changed = '', now, limit = 1_000 }: { changed?: string; now: Date; limit?: number },
): Promise<GrantPlace[]> {
  const { rows } = await sql<GrantPlace>`
    select id, organization_id as "organizationId"
    from open_shared_grants(${now}, ${changed === '' ? null : changed}::uuid, ${limit})`.execute(db);
  return rows;
}

/** Cross-tenant: a host name says which page it is and not whose. */
export async function findOpenPage(
  db: Db,
  { name, now }: { name: string; now: Date },
): Promise<GrantPlace | undefined> {
  const { rows } = await sql<GrantPlace>`
    select id, organization_id as "organizationId" from open_page_named(${name}, ${now})`.execute(db);
  return rows[0];
}

/** Cross-tenant: the SSH grant that this name logs in to. */
export async function findSshLogin(
  db: Db,
  { login, now }: { login: string; now: Date },
): Promise<GrantPlace | undefined> {
  const { rows } = await sql<GrantPlace>`
    select id, organization_id as "organizationId" from open_ssh_login(${hashToken(login)}, ${now})`.execute(
    db,
  );
  return rows[0];
}

/** Cross-tenant: the SSH grant of a name that a setting ended before its time. It logs nobody in. */
export async function findDisabledSshLogin(
  db: Db,
  { login, now }: { login: string; now: Date },
): Promise<GrantPlace | undefined> {
  const { rows } = await sql<GrantPlace>`
    select id, organization_id as "organizationId"
    from disabled_ssh_login(${hashToken(login)}, ${now})`.execute(db);
  return rows[0];
}

/** Cross-tenant: for logins with a key, which name only the session. */
export async function organizationOfSession(db: Db, sessionId: string): Promise<string | undefined> {
  const { rows } = await sql<{ id: string | null }>`
    select organization_of_session(${sessionId}::uuid) as id`.execute(db);
  return rows[0]?.id ?? undefined;
}
