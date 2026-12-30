import type { MachineNetworkList, SecretSourceConfig } from '@yoke/contracts';
import { machineAddresses } from '@yoke/contracts';
import {
  addNetworkPeer,
  enqueueJob,
  getCurrentMachine,
  listMachineNetworks,
  listMachinesOnNetwork,
  listNetworkPeers,
  listSessionSecretBindings,
  type Machine,
  newId,
  removeNetworkPeers,
  type SecretSourceRecord,
  type TenantScope,
  type Trx,
} from '@yoke/db';
import { privateNetworks } from '@yoke/domain';
import type { SecretStore } from '@yoke/secrets';
import { createWireGuardKeyPair } from '@yoke/secrets/sources';

/** In which the networks of a machine mean something. */
const AWAKE: readonly Machine['status'][] = ['booting', 'resuming', 'running'];

/**
 * Gives every address of a network a key pair, and keeps those that there are: the server knows them
 * already. Without a configuration it removes all. Hold `lockSecretSources`.
 */
export async function setNetworkPeers(
  trx: Trx,
  tenant: TenantScope,
  secrets: SecretStore,
  source: Pick<SecretSourceRecord, 'id' | 'name'> & { config: SecretSourceConfig | null },
  now: Date,
): Promise<void> {
  const addresses = new Set(source.config?.kind === 'vpn_wireguard' ? machineAddresses(source.config) : []);
  const peers = await listNetworkPeers(trx, tenant, source.id);
  const obsolete = peers.filter(({ address }) => !addresses.delete(address));
  await removeNetworkPeers(trx, tenant, { ids: obsolete.map(({ id }) => id), now });
  for (const { privateSecretId } of obsolete) await secrets.revoke(trx, tenant, privateSecretId);
  for (const address of addresses) {
    const { privateKey, publicKey } = createWireGuardKeyPair();
    const privateSecretId = await secrets.put(trx, tenant, {
      kind: 'network_peer',
      name: `${source.name} ${address}`,
      value: privateKey,
    });
    await addNetworkPeer(trx, tenant, { sourceId: source.id, address, publicKey, privateSecretId, now });
  }
}

/** Has the worker compare the networks of a machine with those that its session should be in. */
async function updateMachine(trx: Trx, tenant: TenantScope, machineId: string, now: Date): Promise<void> {
  await enqueueJob(trx, tenant, {
    kind: 'vm.networks',
    // Each its own: a job that runs already may have read what was there before.
    key: `${machineId}:${newId()}`,
    payload: { machineId },
    runAt: now,
  });
}

/** After a change of a source or its bindings. Machines that never joined it get to it when they start. */
export async function updateMachinesOf(
  trx: Trx,
  tenant: TenantScope,
  sourceId: string,
  now: Date,
): Promise<void> {
  for (const id of await listMachinesOnNetwork(trx, tenant, sourceId)) {
    await updateMachine(trx, tenant, id, now);
  }
}

export async function updateSessionNetworks(
  trx: Trx,
  tenant: TenantScope,
  session: { id: string; projectId: string },
  now: Date,
): Promise<void> {
  const machine = await getCurrentMachine(trx, tenant, session.id);
  if (!machine || !AWAKE.includes(machine.status)) return;
  const wanted = privateNetworks(await listSessionSecretBindings(trx, tenant, session));
  const joined = await listMachineNetworks(trx, tenant, machine.id);
  if (wanted.size + joined.length > 0) await updateMachine(trx, tenant, machine.id, now);
}

/** The networks of the machine that the session has now. None while it sleeps: it has left them. */
export async function sessionNetworks(
  trx: Trx,
  tenant: TenantScope,
  session: { id: string; projectId: string },
): Promise<MachineNetworkList> {
  const machine = await getCurrentMachine(trx, tenant, session.id);
  if (!machine || !AWAKE.includes(machine.status)) return { items: [], nextCursor: null };
  const wanted = privateNetworks(await listSessionSecretBindings(trx, tenant, session));
  const items = (await listMachineNetworks(trx, tenant, machine.id)).map(({ changedAt, ...network }) => ({
    ...network,
    required: wanted.get(network.sourceId)?.required ?? false,
    changedAt: changedAt.toISOString(),
  }));
  return { items, nextCursor: null };
}

/**
 * Whether a turn can start as far as the networks go that it needs. `wait` when the worker is on it, and
 * tells the runtime's api when it is done. One that failed is tried again for the next turn.
 */
export async function networksForTurn(
  trx: Trx,
  tenant: TenantScope,
  session: { id: string; projectId: string },
  machineId: string,
  now: Date,
): Promise<{ ok: true } | { ok: false; error: string } | { wait: true }> {
  const bindings = await listSessionSecretBindings(trx, tenant, session);
  const required = [...privateNetworks(bindings)].flatMap(([id, network]) => (network.required ? id : []));
  if (required.length === 0) return { ok: true };
  const states = new Map(
    (await listMachineNetworks(trx, tenant, machineId)).map((network) => [network.sourceId, network]),
  );
  // Its binding is newer than the start of the machine.
  if (required.some((id) => !states.has(id))) {
    await updateMachine(trx, tenant, machineId, now);
    return { wait: true };
  }
  const failed = required.flatMap((id) => states.get(id) ?? []).filter(({ state }) => state === 'failed');
  const [first] = failed;
  if (first) {
    await updateMachine(trx, tenant, machineId, now);
    return {
      ok: false,
      error: `The connection "${first.name}" cannot be used: ${first.problem ?? ''}. The machine tries again now.`,
    };
  }
  return required.some((id) => states.get(id)?.state === 'joining') ? { wait: true } : { ok: true };
}
