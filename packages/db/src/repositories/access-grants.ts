import type {
  AccessEndReason,
  AccessGrant,
  AccessKind,
  MachineAccessKind,
  SshLogin,
  UserRef,
} from '@yoke/contracts';
import { type Selectable, sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database } from '../schema.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { hashToken, newToken } from '../tokens.ts';
import { isoOrNull, newId } from '../values.ts';
import type { RuntimeBinding } from './runtime-tokens.ts';

/**
 * NOTIFY channel that says "open access that depends on this may have to end". Payload: the ID of a
 * grant, a session, a sign-in or an organization, or nothing for all of them.
 */
export const ACCESS_CHANGES_CHANNEL = 'access_changes';

export async function notifyAccessChanged(db: Db | Trx, id = ''): Promise<void> {
  await sql`select pg_notify(${ACCESS_CHANGES_CHANNEL}, ${id})`.execute(db);
}

/** Permission to reach one machine once, whether or not it is used. */
export interface StoredGrant {
  id: string;
  sessionId: string;
  machineId: string;
  generation: number;
  userId: string;
  /** The sign-in it was made in. Null for a login with a key. */
  webSessionId: string | null;
  sshKeyId: string | null;
  kind: AccessKind;
  port: number | null;
  viewOnly: boolean;
  clipboard: boolean;
  label: string | null;
  /** Of a page: the first part of its host name. */
  pageName: string | null;
  isPublic: boolean;
  /** Of a page: it ends with the server that it was opened for. */
  followsServer: boolean;
  /** Of a page: since when nothing listens on its port. */
  serverGoneAt: Date | null;
  /** The page or the SSH grant that this is one connection of. */
  parentGrantId: string | null;
  createdAt: Date;
  expiresAt: Date;
  ticketExpiresAt: Date;
  ticketUsedAt: Date | null;
  connectedAt: Date | null;
  endedAt: Date | null;
  endReason: AccessEndReason | null;
}

const toGrant = (row: Selectable<Database['access_grants']>): StoredGrant => ({
  id: row.id,
  sessionId: row.session_id,
  machineId: row.session_vm_id,
  generation: row.generation,
  userId: row.user_id,
  webSessionId: row.web_session_id,
  sshKeyId: row.ssh_key_id,
  kind: row.kind,
  port: row.target_port,
  viewOnly: row.view_only,
  clipboard: row.clipboard,
  label: row.label,
  pageName: row.page_name,
  isPublic: row.is_public,
  followsServer: row.follows_server,
  serverGoneAt: row.server_gone_at,
  parentGrantId: row.page_grant_id,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  ticketExpiresAt: row.ticket_expires_at,
  ticketUsedAt: row.ticket_used_at,
  connectedAt: row.connected_at,
  endedAt: row.ended_at,
  endReason: row.end_reason,
});

/** `webSessionId`: the sign-in of the person who sees it. */
export const toAccessGrant = (
  grant: StoredGrant,
  {
    user,
    webSessionId,
    address,
    listens,
    ssh,
  }: {
    user: UserRef | null;
    webSessionId: string;
    address: string | null;
    listens: boolean | null;
    ssh: SshLogin | null;
  },
): AccessGrant => ({
  id: grant.id,
  sessionId: grant.sessionId,
  generation: grant.generation,
  kind: grant.kind,
  port: grant.port,
  viewOnly: grant.viewOnly,
  clipboard: grant.clipboard,
  label: grant.label,
  address,
  public: grant.isPublic,
  followsServer: grant.followsServer,
  listens,
  ssh,
  userId: grant.userId,
  user,
  createdAt: grant.createdAt.toISOString(),
  expiresAt: grant.expiresAt.toISOString(),
  connectedAt: isoOrNull(grant.connectedAt),
  endedAt: isoOrNull(grant.endedAt),
  endReason: grant.endReason,
  openedHere: grant.webSessionId === webSessionId,
});

/** Returns the only copy of the ticket for the browser's socket. */
export async function createAccessGrant(
  trx: Trx,
  ctx: TenantContext,
  input: {
    sessionId: string;
    machine: { id: string; generation: number };
    webSessionId: string;
    kind: AccessKind;
    port: number | null;
    /** For a desktop. */
    viewOnly?: boolean;
    clipboard?: boolean;
    expiresAt: Date;
    ticketExpiresAt: Date;
    now: Date;
  },
): Promise<{ grant: StoredGrant; ticket: string }> {
  const ticket = newToken();
  const row = await trx
    .insertInto('access_grants')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      session_id: input.sessionId,
      session_vm_id: input.machine.id,
      generation: input.machine.generation,
      user_id: ctx.userId,
      web_session_id: input.webSessionId,
      kind: input.kind,
      target_port: input.port,
      view_only: input.viewOnly ?? false,
      clipboard: input.clipboard ?? false,
      created_at: input.now,
      expires_at: input.expiresAt,
      ticket_hash: hashToken(ticket),
      ticket_expires_at: input.ticketExpiresAt,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return { grant: toGrant(row), ticket };
}

export async function getAccessGrant(
  trx: Trx,
  tenant: TenantScope,
  grantId: string,
): Promise<StoredGrant | undefined> {
  const row = await trx
    .selectFrom('access_grants')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', grantId)
    .executeTakeFirst();
  return row && toGrant(row);
}

/** Grants of a session that somebody uses or still can use, oldest first. Not each connection of a shared one. */
export async function listOpenAccessGrants(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, now }: { sessionId: string; now: Date },
): Promise<StoredGrant[]> {
  const rows = await trx
    .selectFrom('access_grants')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('page_grant_id', 'is', null)
    .where('ended_at', 'is', null)
    .where('expires_at', '>', now)
    .where((eb) => eb.or([eb('ticket_used_at', 'is not', null), eb('ticket_expires_at', '>', now)]))
    .orderBy('id')
    .execute();
  return rows.map(toGrant);
}

/**
 * Takes the ticket of a grant, once, in the sign-in it was given to. The api instance that calls this
 * holds the browser's socket; the machine is to dial it at `dialUrl`.
 */
export async function takeAccessTicket(
  trx: Trx,
  tenant: TenantScope,
  input: {
    grantId: string;
    sessionId: string;
    webSessionId: string;
    ticket: string;
    dialUrl: string | null;
    now: Date;
  },
): Promise<StoredGrant | undefined> {
  const row = await trx
    .updateTable('access_grants')
    .set({ ticket_used_at: input.now, dial_url: input.dialUrl })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', input.grantId)
    .where('session_id', '=', input.sessionId)
    .where('web_session_id', '=', input.webSessionId)
    .where('ticket_hash', '=', hashToken(input.ticket))
    .where('ticket_used_at', 'is', null)
    .where('ticket_expires_at', '>', input.now)
    .where('ended_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
  return row && toGrant(row);
}

export interface AccessRequestToMachine {
  grant: StoredGrant & { kind: MachineAccessKind };
  dialUrl: string | null;
  /** The only copy of the token for the machine's socket. */
  token: string;
}

/**
 * The grants whose browser waits for this machine. Each is returned once, and again with `repeat`: for a new
 * connection of the runtime, because the one before may have lost it. Its token then works next to the last
 * one, which the machine may be using at this moment, and the grant takes only one of them.
 */
export async function takeAccessRequests(
  trx: Trx,
  { organizationId, machineId }: RuntimeBinding,
  { now, repeat = false }: { now: Date; repeat?: boolean },
): Promise<AccessRequestToMachine[]> {
  const waiting = trx
    .selectFrom('access_grants')
    .select('id')
    .where('organization_id', '=', organizationId)
    .where('session_vm_id', '=', machineId)
    // Nothing is dialled for these themselves, only for their connections.
    .where('kind', 'not in', ['page', 'ssh'])
    .where('ended_at', 'is', null)
    .where('machine_token_used_at', 'is', null)
    .where('ticket_used_at', 'is not', null)
    .where('expires_at', '>', now)
    .orderBy('id')
    .forUpdate();
  // What the last connection takes at this moment is waited for, and then repeated.
  const due = await (repeat ? waiting : waiting.where('requested_at', 'is', null).skipLocked()).execute();
  const requests: AccessRequestToMachine[] = [];
  for (const { id } of due) {
    const token = newToken();
    const row = await trx
      .updateTable('access_grants')
      .set((eb) => ({
        requested_at: now,
        machine_token_hash: hashToken(token),
        machine_token_hash_before: eb.ref('machine_token_hash'),
      }))
      .where('organization_id', '=', organizationId)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const grant = toGrant(row);
    if (grant.kind === 'page' || grant.kind === 'ssh') throw new Error('unreachable');
    requests.push({ grant: { ...grant, kind: grant.kind }, dialUrl: row.dial_url, token });
  }
  return requests;
}

/** Takes the token of the machine's socket, once. False when it is wrong, used, or the grant ended. */
export async function takeAccessMachineToken(
  trx: Trx,
  tenant: TenantScope,
  { grantId, token, now }: { grantId: string; token: string; now: Date },
): Promise<boolean> {
  const { numUpdatedRows } = await trx
    .updateTable('access_grants')
    .set({ machine_token_used_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', grantId)
    .where((eb) =>
      eb.or([
        eb('machine_token_hash', '=', hashToken(token)),
        eb('machine_token_hash_before', '=', hashToken(token)),
      ]),
    )
    .where('machine_token_used_at', 'is', null)
    .where('ended_at', 'is', null)
    .where('expires_at', '>', now)
    .executeTakeFirst();
  return numUpdatedRows > 0n;
}

/** Both ends are joined. False when they were before. */
export async function markAccessConnected(
  trx: Trx,
  tenant: TenantScope,
  { grantId, now }: { grantId: string; now: Date },
): Promise<boolean> {
  const { numUpdatedRows } = await trx
    .updateTable('access_grants')
    .set({ connected_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', grantId)
    .where('connected_at', 'is', null)
    .executeTakeFirst();
  return numUpdatedRows > 0n;
}

/**
 * Ends a grant and tells whoever holds its sockets. `ended` is false when it had ended already: then
 * the reason of that time stays.
 */
export async function endAccessGrant(
  trx: Trx,
  tenant: TenantScope,
  { grantId, reason, now }: { grantId: string; reason: AccessEndReason; now: Date },
): Promise<{ grant: StoredGrant | undefined; ended: boolean }> {
  const row = await trx
    .updateTable('access_grants')
    .set({ ended_at: now, end_reason: reason })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', grantId)
    .where('ended_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
  if (!row) return { grant: await getAccessGrant(trx, tenant, grantId), ended: false };
  await notifyAccessChanged(trx, grantId);
  return { grant: toGrant(row), ended: true };
}

/** How much went through a grant that is over. */
export async function recordAccessBytes(
  trx: Trx,
  tenant: TenantScope,
  { grantId, toMachine, fromMachine }: { grantId: string; toMachine: number; fromMachine: number },
): Promise<void> {
  await trx
    .updateTable('access_grants')
    .set({ bytes_to_machine: toMachine, bytes_from_machine: fromMachine })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', grantId)
    .execute();
}

/** Cross-tenant: grants past their end that nobody holds, so nobody ended them. */
export async function listStaleAccessGrants(
  db: Db,
  { now, limit = 100 }: { now: Date; limit?: number },
): Promise<(TenantScope & { id: string })[]> {
  const { rows } = await sql<TenantScope & { id: string }>`
    select id, organization_id as "organizationId" from stale_access_grants(${now}, ${limit})`.execute(db);
  return rows;
}
