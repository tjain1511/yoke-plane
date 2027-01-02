import type { CredentialsKind, CredentialsResult } from '@yoke/contracts';
import { getSession, listUnfinishedTurns, type RuntimeBinding, withTenant } from '@yoke/db';
import { isTurnActive } from '@yoke/domain';
import { connectionError, planSecrets, readSecrets } from '../session-secrets.ts';
import { loadSettings } from '../settings.ts';
import { machineAccess } from './machine-access.ts';
import type { RuntimeDeps } from './connection.ts';

/**
 * What a process in the machine gets when it asks: the values of the bindings that count now, read again.
 * Only for the turn that runs on this very machine, or, without a turn, where the whole machine has them.
 */
export async function answerCredentialsRequest(
  deps: Pick<RuntimeDeps, 'db' | 'clock' | 'config' | 'secrets' | 'sources'>,
  binding: RuntimeBinding,
  { turnId, kind }: { turnId: string | null; kind: CredentialsKind },
): Promise<CredentialsResult['result']> {
  const plan = await withTenant(deps.db, binding, async (trx) => {
    const purpose = 'refresh';
    if (turnId === null) {
      const access = await machineAccess(trx, deps, binding);
      if (!access) return 'they are only there during a turn';
      const holder = { machineId: binding.machineId };
      return planSecrets(trx, binding, deps, { ...access, holder, purpose, only: kind });
    }
    const turns = await listUnfinishedTurns(trx, binding, binding.sessionId);
    const turn = turns.find(({ id }) => id === turnId);
    const session = await getSession(trx, binding, binding.sessionId);
    if (!session || !turn || !isTurnActive(turn.status) || turn.generation !== binding.generation) {
      return 'the turn is over';
    }
    const whose = { projectId: session.projectId, userId: session.ownerUserId };
    const settings = await loadSettings(trx, binding, deps.config, whose);
    return planSecrets(trx, binding, deps, { session, holder: { turnId }, purpose, settings, only: kind });
  });
  if (typeof plan === 'string') return { ok: false, error: plan };
  if (!plan) return { ok: false, error: 'the session has no secret bindings any more' };
  const read = await readSecrets(deps, binding, plan);
  if (!read.ok) return { ok: false, error: read.error };
  const values = kind === 'aws' ? read.aws : read.environment;
  const [lost] = read.missing;
  // Some of them are better than none, and an empty answer would say that there is nothing to have.
  if (lost && (!values || Object.keys(values).length === 0)) {
    return { ok: false, error: connectionError(lost.name, lost.reason) };
  }
  if (!values) return { ok: false, error: 'the session has no keys for AWS any more' };
  return { ok: true, values, expiresAt: read.expiresAt?.toISOString() ?? null };
}
