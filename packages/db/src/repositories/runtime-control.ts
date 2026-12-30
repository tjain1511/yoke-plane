import type { MachineStatus } from '@yoke/contracts';
import { sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Trx } from '../tenancy.ts';
import { hashToken } from '../tokens.ts';
import type { RuntimeBinding } from './runtime-tokens.ts';

/** Sent when a runtime connects. The payload is `<machineId>:<order>`. Only api instances listen. */
export const RUNTIME_CONNECTIONS_CHANNEL = 'runtime_connections';

/**
 * Tells every api instance that a machine's runtime has a new connection, so whoever holds an older
 * one drops it. The returned order grows with each connection of a machine, because
 * `consumeRuntimeToken` lets its handshakes write only one after the other.
 */
export async function announceRuntimeConnection(trx: Trx, machineId: string): Promise<bigint> {
  const { rows } = await sql<{ order: string }>`select pg_current_xact_id()::text as "order"`.execute(trx);
  const order = rows[0]?.order;
  if (order === undefined) throw new Error('pg_current_xact_id returned no row');
  await sql`select pg_notify(${RUNTIME_CONNECTIONS_CHANNEL}, ${`${machineId}:${order}`})`.execute(trx);
  return BigInt(order);
}

/** After `consumeRuntimeToken` refused: whom the token was issued for, whether or not it is still valid. */
export async function describeRuntimeToken(
  db: Db,
  token: string,
): Promise<(RuntimeBinding & { machineStatus: MachineStatus }) | undefined> {
  const { rows } = await sql<RuntimeBinding & { machineStatus: MachineStatus }>`
    select organization_id as "organizationId", session_id as "sessionId", generation,
      machine_id as "machineId", machine_status as "machineStatus"
    from describe_runtime_token(${hashToken(token)})`.execute(db);
  return rows[0];
}
