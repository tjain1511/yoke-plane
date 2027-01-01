import {
  MACHINE_SERVERS_SINCE,
  type MachineServer,
  type MachineServersTask,
  type ServerUse,
  type Session,
  type StoredSessionEvent,
} from '@yoke/contracts';
import {
  getLastMachineServers,
  listRepositoryServers,
  listSessionConnectors,
  type RuntimeBinding,
  type TenantScope,
  type Trx,
  updateMachine,
} from '@yoke/db';
import type { ResolvedSettings } from '@yoke/domain';
import { getHarnessAdapter } from '@yoke/harness-adapters';
import type { Action } from './http/tenant.ts';
import { type Asked, askOnMachine } from './workspace.ts';

/** Whether the harness can use MCP servers of its own configuration at all (ADR 0053). */
export const hasOwnServers = ({ harness }: Pick<Session, 'harness'>): boolean =>
  getHarnessAdapter(harness).ownServers !== undefined;

/** Which of them the next turn of a session uses. Undefined: none. */
export async function serversForTurn(
  trx: Trx,
  tenant: TenantScope,
  settings: ResolvedSettings,
  session: Pick<Session, 'id' | 'harness'>,
): Promise<ServerUse | undefined> {
  if (!settings['harness.machineServers'].value || !hasOwnServers(session)) return undefined;
  const connectors = await listSessionConnectors(trx, tenant, session.id);
  const choice = settings['harness.repositoryServers'].value;
  return {
    taken: connectors.map(({ name }) => name),
    repository:
      choice === 'ignore'
        ? null
        : choice === 'use'
          ? 'all'
          : await listRepositoryServers(trx, tenant, session.id),
  };
}

/** Of these the conversation tells. The others are as somebody wants them. */
const NEWS: readonly MachineServer['state'][] = ['offered', 'shadowed', 'refused', 'needs_sign_in', 'failed'];

/** Keeps how a turn found them, and says which of it is new to the conversation. */
export async function recordMachineServers(
  trx: Trx,
  binding: RuntimeBinding,
  { turnId, servers }: { turnId: string; servers: MachineServer[] },
): Promise<Extract<StoredSessionEvent, { type: 'servers.changed' }>> {
  const before = await getLastMachineServers(trx, binding, binding.sessionId);
  await updateMachine(trx, binding, binding.machineId, { servers });
  const news = servers.filter(
    ({ digest, origin, state }) =>
      NEWS.includes(state) &&
      !before.some((one) => one.digest === digest && one.origin === origin && one.state === state),
  );
  return { v: 1, type: 'servers.changed', turnId, servers, news: news.map(({ name }) => name) };
}

/** Asks the machine about them. The caller has checked who may do that. */
export const askAboutServers = (call: Action, session: Session, task: MachineServersTask): Promise<Asked> =>
  askOnMachine(call, session, task, MACHINE_SERVERS_SINCE);
