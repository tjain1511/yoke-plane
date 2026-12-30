import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { hashToken, newToken } from '../tokens.ts';
import { newId } from '../values.ts';
import type { RuntimeBinding } from './runtime-tokens.ts';

/** The turn that a call to the gateway belongs to. */
export interface GatewayBinding extends RuntimeBinding {
  turnId: string;
}

/**
 * Returns the only copy of a token for one turn on one machine. It works until the turn ends or the
 * machine goes, so a turn that is sent twice can have two. Those of earlier turns are deleted.
 */
export async function mintGatewayToken(
  trx: Trx,
  binding: GatewayBinding,
  { expiresAt }: { expiresAt: Date },
): Promise<string> {
  await trx
    .deleteFrom('gateway_tokens')
    .where('organization_id', '=', binding.organizationId)
    .where('session_id', '=', binding.sessionId)
    .where('turn_id', '!=', binding.turnId)
    .execute();
  const token = newToken();
  await trx
    .insertInto('gateway_tokens')
    .values({
      id: newId(),
      organization_id: binding.organizationId,
      session_id: binding.sessionId,
      session_vm_id: binding.machineId,
      turn_id: binding.turnId,
      token_hash: hashToken(token),
      expires_at: expiresAt,
    })
    .execute();
  return token;
}

/**
 * What a token stands for. Undefined when it is unknown or expired, or its machine is being destroyed
 * or gone. Whether the turn still runs is for the caller to check, in the tenant's own transaction.
 */
export async function findGatewayToken(
  db: Db,
  { token, now }: { token: string; now: Date },
): Promise<GatewayBinding | undefined> {
  const { rows } = await sql<GatewayBinding>`
    select organization_id as "organizationId", session_id as "sessionId", generation,
      machine_id as "machineId", turn_id as "turnId"
    from find_gateway_token(${hashToken(token)}, ${now})`.execute(db);
  return rows[0];
}

/** Asks for the tools of a connector to be listed as the acting user. The token works once. */
export async function createConnectorRefresh(
  trx: Trx,
  ctx: TenantContext,
  { connectorId, expiresAt }: { connectorId: string; expiresAt: Date },
): Promise<string> {
  // What an earlier request left behind when the gateway could not be reached.
  await trx
    .deleteFrom('connector_refreshes')
    .where('organization_id', '=', ctx.organizationId)
    .where('expires_at', '<', new Date(expiresAt.getTime() - 3_600_000))
    .execute();
  const token = newToken();
  await trx
    .insertInto('connector_refreshes')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      connector_id: connectorId,
      user_id: ctx.userId,
      token_hash: hashToken(token),
      expires_at: expiresAt,
    })
    .execute();
  return token;
}

/** Uses up the token. Undefined when it is unknown, used or expired. */
export async function claimConnectorRefresh(
  db: Db,
  { token, now }: { token: string; now: Date },
): Promise<(TenantScope & { connectorId: string; userId: string }) | undefined> {
  const { rows } = await sql<TenantScope & { connectorId: string; userId: string }>`
    select organization_id as "organizationId", connector_id as "connectorId", user_id as "userId"
    from claim_connector_refresh(${hashToken(token)}, ${now})`.execute(db);
  return rows[0];
}
