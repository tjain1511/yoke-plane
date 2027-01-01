import type { MachineNetworkList, SecretSourceConfig } from '@yoke/contracts';
import { machineAddresses } from '@yoke/contracts';
import {
  addNetworkPeer,
  type BindingSession,
  enqueueJob,
  getCurrentMachine,
  listMachineNetworks,
  listMachinesOnNetwork,
  listNetworkPeers,
  listSessionSecretBindings,
  type Machine,
  newId,
  recordSecretSourceFailure,
  removeNetworkPeers,
  type SecretSourceRecord,
  type TenantScope,
  type Trx,
} from '@yoke/db';
import {
  type Availability,
  connectionProblem,
  privateNetworks,
  type ResolvedSettings,
  sessionsNeed,
} from '@yoke/domain';
import type { SecretStore } from '@yoke/secrets';
import { createWireGuardKeyPair } from '@yoke/secrets/sources';
import { connectionError } from './session-secrets.ts';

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
  session: BindingSession,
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
  session: BindingSession,
): Promise<MachineNetworkList> {
  const machine = await getCurrentMachine(trx, tenant, session.id);
  if (!machine || !AWAKE.includes(machine.status)) return { items: [], nextCursor: null };
  const bindings = await listSessionSecretBindings(trx, tenant, session);
  const wanted = privateNetworks(bindings);
  const needed = new Set(bindings.flatMap(({ source }) => (source.required ? source.id : [])));
  const items = (await listMachineNetworks(trx, tenant, machine.id)).map(({ changedAt, ...network }) => ({
    ...network,
    required: needed.has(network.sourceId) || (wanted.get(network.sourceId)?.required ?? false),
    changedAt: changedAt.toISOString(),
  }));
  return { items, nextCursor: null };
}

/**
 * Whether a turn can start as far as the networks go, and without which. `wait` when the worker is on one that
 * sessions need, and tells the runtime's api when it is done. One that failed is tried again for the next turn.
 */
export async function networksForTurn(
  trx: Trx,
  tenant: TenantScope,
  session: BindingSession,
  { machineId, settings, now }: { machineId: string; settings: ResolvedSettings; now: Date },
): Promise<{ ok: true; found: Required<Availability> } | { ok: false; error: string } | { wait: true }> {
  const found: Required<Availability> = { missing: [], working: [], unknown: [] };
  const bindings = await listSessionSecretBindings(trx, tenant, session);
  const networks = [...privateNetworks(bindings).keys()].flatMap((id) => {
    const own = bindings.filter(({ sourceId }) => sourceId === id);
    const source = own[0]?.source;
    const required = own.some(({ delivery }) =>
      sessionsNeed({ required: source?.required ?? false, delivery }, settings),
    );
    return source ? { source, required } : [];
  });
  if (networks.length === 0) return { ok: true, found };
  const states = new Map(
    (await listMachineNetworks(trx, tenant, machineId)).map((network) => [network.sourceId, network]),
  );
  let refused: string | undefined;
  let [again, wait] = [false, false];
  for (const { source, required } of networks) {
    const { id, name, config, disabledAt, ownerUserId } = source;
    const resource = { kind: 'connection', id, name } as const;
    const network = states.get(id);
    if (network?.state === 'connected') found.working.push(resource);
    else if (network?.state !== 'failed') {
      // Without a state its binding is newer than the start of the machine.
      if (!network) again ||= required;
      wait ||= required;
      found.unknown.push(resource);
    } else {
      again = true;
      const reason = network.problem ?? 'the machine could not join it';
      const off = connectionProblem(
        { kind: config.kind, disabled: disabledAt !== null, personal: ownerUserId !== null },
        settings,
      );
      const problem = { code: off?.code ?? 'unavailable', reason } as const;
      if (!off) await recordSecretSourceFailure(trx, tenant, { id, ...problem, now });
      if (required) refused ??= `${connectionError(name, reason)} The machine tries again now.`;
      else found.missing.push({ ...resource, ...problem });
    }
  }
  if (again) await updateMachine(trx, tenant, machineId, now);
  if (refused !== undefined) return { ok: false, error: refused };
  return wait ? { wait: true } : { ok: true, found };
}
