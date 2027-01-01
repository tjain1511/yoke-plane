import type { MachineRef, NetworkReport, PrivateNetwork } from '@yoke/compute-adapters';
import { SecretSourceCredential } from '@yoke/contracts';
import {
  appendAudit,
  borrowNetworkPeer,
  getMachine,
  getSession,
  leaveMachineNetworks,
  listMachineNetworks,
  listSessionSecretBindings,
  listSettingLayers,
  type Machine,
  notifyRuntimeControl,
  recordSecretSourceUse,
  type SecretSourceRecord,
  setMachineNetwork,
  type TenantScope,
  type Trx,
  withTenant,
} from '@yoke/db';
import { connectionProblem, privateNetworks, resolveSettings } from '@yoke/domain';
import { SecretUnavailableError } from '@yoke/secrets';
import type { JobPayload } from '../jobs/kinds.ts';
import { DONE, type JobOutcome } from '../jobs/runner.ts';
import { type Compute, computeFor, storedRef } from './compute.ts';
import type { ControllerDeps } from './deps.ts';

/** In which a machine is up, so that it can be in a network. */
const AWAKE: readonly Machine['status'][] = ['booting', 'resuming', 'running'];

/** What a machine should join. Undefined when there is nothing to do. Holds secrets: keep it briefly. */
async function planNetworks(
  trx: Trx,
  deps: ControllerDeps,
  tenant: TenantScope,
  machineId: string,
  possible: boolean,
): Promise<PrivateNetwork[] | undefined> {
  const machine = await getMachine(trx, tenant, machineId);
  if (!machine || !AWAKE.includes(machine.status)) return undefined;
  const session = await getSession(trx, tenant, machine.sessionId);
  if (!session) return undefined;
  const bindings = await listSessionSecretBindings(trx, tenant, session);
  const wanted = privateNetworks(bindings);
  const left = await leaveMachineNetworks(trx, tenant, { machineId, keep: [...wanted.keys()] });
  if (wanted.size === 0 && left.length === 0) return undefined;

  const { projectId, ownerUserId: userId } = session;
  const settings = resolveSettings(await listSettingLayers(trx, tenant, { projectId, userId }));
  const sources = new Map(bindings.map(({ source }) => [source.id, source]));
  const networks: PrivateNetwork[] = [];
  for (const sourceId of wanted.keys()) {
    const source = sources.get(sourceId);
    if (source?.config.kind !== 'vpn_wireguard') continue;
    const { routes } = source.config;
    const off = connectionProblem(
      {
        kind: source.config.kind,
        disabled: source.disabledAt !== null,
        personal: source.ownerUserId !== null,
      },
      settings,
    );
    const network =
      off?.reason ??
      (possible
        ? await networkFor(trx, deps, tenant, machine, source)
        : 'machines of this compute provider cannot join private networks');
    const now = deps.clock.now();
    const state =
      typeof network === 'string'
        ? ({ state: 'failed', problem: network } as const)
        : ({ state: 'joining', address: network.address } as const);
    await setMachineNetwork(trx, tenant, { machineId, sourceId, routes, now, ...state });
    if (typeof network !== 'string') networks.push(network);
  }
  // A machine that cannot join any has none to leave.
  return possible ? networks : undefined;
}

/** The address and the keys that the machine borrows, or why it cannot. */
async function networkFor(
  trx: Trx,
  { secrets }: ControllerDeps,
  tenant: TenantScope,
  { id: machineId, sessionId }: Machine,
  { id: sourceId, config, credentialSecretId }: SecretSourceRecord,
): Promise<PrivateNetwork | string> {
  if (config.kind !== 'vpn_wireguard') return 'it is no private network';
  const peer = await borrowNetworkPeer(trx, tenant, { sourceId, machineId });
  if (!peer) return `other machines use all ${String(config.machines)} of its addresses`;
  const use = {
    purpose: 'machine.network',
    context: { sessionId, machineId, secretSourceId: sourceId },
  };
  try {
    const privateKey = await secrets.resolve(trx, tenant, peer.privateSecretId, use);
    const stored =
      credentialSecretId === null
        ? undefined
        : SecretSourceCredential.parse(
            JSON.parse(await secrets.resolve(trx, tenant, credentialSecretId, use)),
          );
    const presharedKey = stored && 'presharedKey' in stored ? stored.presharedKey : undefined;
    return {
      id: sourceId,
      privateKey,
      address: peer.address,
      server: { publicKey: config.serverPublicKey, presharedKey, endpoint: config.endpoint },
      routes: config.routes,
      dns: { servers: config.dnsServers, domains: config.dnsDomains },
    };
  } catch (error) {
    if (!(error instanceof SecretUnavailableError)) throw error;
    return 'its stored keys cannot be read';
  }
}

/**
 * Puts a machine in the private networks of its session, and takes it out of the others. A network that
 * cannot be joined is recorded and keeps nothing else back: the api decides whether turns start without it.
 */
export async function joinNetworks(
  deps: ControllerDeps,
  tenant: TenantScope,
  machineId: string,
  { adapter, ctx }: Compute,
  ref: MachineRef,
): Promise<void> {
  const possible = (await adapter.capabilities(ctx)).privateNetworks && adapter.joinNetworks !== undefined;
  const networks = await withTenant(deps.db, tenant, (trx) =>
    planNetworks(trx, deps, tenant, machineId, possible),
  );
  if (!networks || !adapter.joinNetworks) return;
  let reports: NetworkReport[];
  try {
    reports = await adapter.joinNetworks(ctx, ref, networks);
  } catch (error) {
    deps.log.error({ err: error, machineKey: ref.machineKey }, 'could not set up private networks');
    const problem = 'the machine could not be set up for it';
    reports = networks.map(({ id }) => ({ id, ok: false, problem }));
  }
  await withTenant(deps.db, tenant, async (trx) => {
    const now = deps.clock.now();
    for (const { id: sourceId, address, routes } of networks) {
      const report = reports.find(({ id }) => id === sourceId);
      const problem = report?.ok
        ? undefined
        : (report?.problem ?? 'the machine did not say whether it worked');
      await setMachineNetwork(trx, tenant, {
        machineId,
        sourceId,
        address,
        routes,
        now,
        ...(problem === undefined ? { state: 'connected' } : { state: 'failed', problem }),
      });
      await appendAudit(trx, tenant, {
        at: now,
        actorUserId: null,
        actorKind: 'system',
        action: 'machine.network',
        targetType: 'secret_source',
        targetId: sourceId,
        outcome: problem === undefined ? 'ok' : 'failed',
        detail: { machineId, address, ...(problem !== undefined && { reason: problem }) },
      });
    }
    await recordSecretSourceUse(trx, tenant, {
      ids: reports.flatMap(({ id, ok }) => (ok ? id : [])),
      now,
    });
  });
}

/** `vm.networks`: something changed about the networks of a machine that is awake, or one failed. */
export async function updateNetworks(
  deps: ControllerDeps,
  tenant: TenantScope,
  { machineId }: JobPayload<'vm.networks'>,
): Promise<JobOutcome> {
  const machine = await withTenant(deps.db, tenant, (trx) => getMachine(trx, tenant, machineId));
  if (!machine?.providerRef || !AWAKE.includes(machine.status)) return DONE;
  await joinNetworks(deps, tenant, machineId, await computeFor(deps, tenant, machine), storedRef(machine));
  // A turn may wait for it.
  await withTenant(deps.db, tenant, (trx) => notifyRuntimeControl(trx, tenant, machineId));
  return DONE;
}

/** Nobody works on them any more, so none may stay `joining`. */
export async function abandonNetworks(
  deps: ControllerDeps,
  tenant: TenantScope,
  { machineId }: JobPayload<'vm.networks'>,
): Promise<void> {
  await withTenant(deps.db, tenant, async (trx) => {
    for (const { sourceId, routes, state } of await listMachineNetworks(trx, tenant, machineId)) {
      if (state !== 'joining') continue;
      const now = deps.clock.now();
      const problem = 'the machine could not be set up for it';
      await setMachineNetwork(trx, tenant, { machineId, sourceId, routes, now, state: 'failed', problem });
    }
    await notifyRuntimeControl(trx, tenant, machineId);
  });
}
