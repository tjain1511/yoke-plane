import type { Session } from '@yoke/contracts';
import { getMachine, getMembershipRole, getSession, type RuntimeBinding, type Trx } from '@yoke/db';
import { can, type ResolvedSettings } from '@yoke/domain';
import { loadSettings } from '../settings.ts';
import type { RuntimeDeps } from './connection.ts';

/**
 * Whose values the whole machine may have now, and by which settings. Null when it may have none: the session
 * is over, the machine is about to sleep or to go, its owner may not use connections any more, or the
 * settings keep the values to turns.
 */
export async function machineAccess(
  trx: Trx,
  { config }: Pick<RuntimeDeps, 'config'>,
  binding: RuntimeBinding,
): Promise<{ session: Session; settings: ResolvedSettings } | null> {
  const session = await getSession(trx, binding, binding.sessionId);
  const machine = await getMachine(trx, binding, binding.machineId);
  if (session?.status !== 'open' || !machine) return null;
  if (!['booting', 'running', 'resuming'].includes(machine.status)) return null;
  const { projectId, ownerUserId: userId } = session;
  const role = await getMembershipRole(trx, { organizationId: binding.organizationId, userId });
  if (role === undefined || !can(role, 'secret_source.use')) return null;
  const settings = await loadSettings(trx, binding, config, { projectId, userId });
  return settings['secrets.availability'].value === 'machine' ? { session, settings } : null;
}
