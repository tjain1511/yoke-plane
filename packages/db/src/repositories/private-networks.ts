import type { MachineNetworkState } from '@yoke/contracts';
import { sql } from 'kysely';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId, toJson } from '../values.ts';

/** An address of a private network with the key pair that the server knows it by. */
export interface NetworkPeer {
  id: string;
  address: string;
  publicKey: string;
  privateSecretId: string;
  /** A machine that is awake has it. */
  inUse: boolean;
}

/** Machines that are asleep or gone need no address. */
const HOLDS_ADDRESS = sql<boolean>`exists (
  select from session_vms v where v.id = network_peers.machine_id
    and v.status not in ('paused', 'destroyed', 'failed'))`;

export async function listNetworkPeers(
  trx: Trx,
  { organizationId }: TenantScope,
  sourceId: string,
): Promise<NetworkPeer[]> {
  return trx
    .selectFrom('network_peers')
    .select([
      'id',
      'address',
      'public_key as publicKey',
      'private_secret_id as privateSecretId',
      HOLDS_ADDRESS.as('inUse'),
    ])
    .where('organization_id', '=', organizationId)
    .where('source_id', '=', sourceId)
    .where('removed_at', 'is', null)
    .orderBy(sql`address::inet`)
    .execute();
}

/** Hold `lockSecretSources`. */
export async function addNetworkPeer(
  trx: Trx,
  { organizationId }: TenantScope,
  peer: { sourceId: string; address: string; publicKey: string; privateSecretId: string; now: Date },
): Promise<void> {
  await trx
    .insertInto('network_peers')
    .values({
      id: newId(),
      organization_id: organizationId,
      source_id: peer.sourceId,
      address: peer.address,
      public_key: peer.publicKey,
      private_secret_id: peer.privateSecretId,
      created_at: peer.now,
    })
    .execute();
}

/** Revoke their private keys in the same transaction. */
export async function removeNetworkPeers(
  trx: Trx,
  { organizationId }: TenantScope,
  { ids, now }: { ids: readonly string[]; now: Date },
): Promise<void> {
  if (ids.length === 0) return;
  await trx
    .updateTable('network_peers')
    .set({ removed_at: now })
    .where('organization_id', '=', organizationId)
    .where('id', 'in', ids)
    .execute();
}

/** Lends a machine an address, the one that it had if nobody took it. Undefined when all are in use. */
export async function borrowNetworkPeer(
  trx: Trx,
  { organizationId }: TenantScope,
  { sourceId, machineId }: { sourceId: string; machineId: string },
): Promise<Omit<NetworkPeer, 'inUse'> | undefined> {
  const free = await trx
    .selectFrom('network_peers')
    .select(['id', 'address', 'public_key as publicKey', 'private_secret_id as privateSecretId'])
    .where('organization_id', '=', organizationId)
    .where('source_id', '=', sourceId)
    .where('removed_at', 'is', null)
    .where((eb) => eb.or([eb('machine_id', '=', machineId), eb.not(HOLDS_ADDRESS)]))
    .orderBy((eb) => eb.fn.coalesce(eb('machine_id', '=', machineId), eb.lit(false)), 'desc')
    .orderBy((eb) => eb('machine_id', 'is', null), 'desc')
    .orderBy(sql`address::inet`)
    .limit(1)
    .forUpdate()
    .skipLocked()
    .executeTakeFirst();
  if (!free) return undefined;
  await trx
    .updateTable('network_peers')
    .set({ machine_id: machineId })
    .where('organization_id', '=', organizationId)
    .where('id', '=', free.id)
    .execute();
  return free;
}

export interface MachineNetwork {
  sourceId: string;
  name: string;
  state: MachineNetworkState;
  problem: string | null;
  address: string | null;
  routes: string[];
  changedAt: Date;
}

export async function listMachineNetworks(
  trx: Trx,
  { organizationId }: TenantScope,
  machineId: string,
): Promise<MachineNetwork[]> {
  return trx
    .selectFrom('machine_networks as n')
    .innerJoin('secret_sources as s', 's.id', 'n.source_id')
    .select([
      'n.source_id as sourceId',
      's.name',
      'n.state',
      'n.problem',
      'n.address',
      'n.routes',
      'n.changed_at as changedAt',
    ])
    .where('n.organization_id', '=', organizationId)
    .where('n.machine_id', '=', machineId)
    .orderBy('s.name')
    .orderBy('n.source_id')
    .execute();
}

export async function setMachineNetwork(
  trx: Trx,
  { organizationId }: TenantScope,
  network: {
    machineId: string;
    sourceId: string;
    state: MachineNetworkState;
    /** Only for `failed`. */
    problem?: string;
    address?: string | undefined;
    routes: readonly string[];
    now: Date;
  },
): Promise<void> {
  const values = {
    state: network.state,
    problem: network.problem ?? null,
    address: network.address ?? null,
    routes: toJson(network.routes),
    changed_at: network.now,
  };
  await trx
    .insertInto('machine_networks')
    .values({
      organization_id: organizationId,
      machine_id: network.machineId,
      source_id: network.sourceId,
      ...values,
    })
    .onConflict((conflict) => conflict.columns(['machine_id', 'source_id']).doUpdateSet(values))
    .execute();
}

/** Forgets the networks of a machine that are not among `keep`, and gives their addresses back. */
export async function leaveMachineNetworks(
  trx: Trx,
  { organizationId }: TenantScope,
  { machineId, keep }: { machineId: string; keep: readonly string[] },
): Promise<string[]> {
  const left = await trx
    .deleteFrom('machine_networks')
    .where('organization_id', '=', organizationId)
    .where('machine_id', '=', machineId)
    .$if(keep.length > 0, (query) => query.where('source_id', 'not in', keep))
    .returning('source_id')
    .execute();
  const ids = left.map(({ source_id }) => source_id);
  if (ids.length > 0) {
    await trx
      .updateTable('network_peers')
      .set({ machine_id: null })
      .where('organization_id', '=', organizationId)
      .where('machine_id', '=', machineId)
      .where('source_id', 'in', ids)
      .execute();
  }
  return ids;
}

/** Machines that are awake and joined, or tried to join, this network. */
export async function listMachinesOnNetwork(
  trx: Trx,
  { organizationId }: TenantScope,
  sourceId: string,
): Promise<string[]> {
  const rows = await trx
    .selectFrom('machine_networks as n')
    .innerJoin('session_vms as v', 'v.id', 'n.machine_id')
    .select('n.machine_id')
    .where('n.organization_id', '=', organizationId)
    .where('n.source_id', '=', sourceId)
    .where('v.status', 'in', ['booting', 'running', 'resuming'])
    .execute();
  return rows.map(({ machine_id }) => machine_id);
}
