import type { ConnectorCredentialRequest, ConnectorCredentialResult } from '@yoke/contracts';
import {
  getSession,
  listSessionConnectors,
  listUnfinishedTurns,
  type RuntimeBinding,
  withTenant,
} from '@yoke/db';
import { isTurnActive } from '@yoke/domain';
import { type AccessDeps, freshAccess } from '../harness-access.ts';
import { isForHarness } from '../harness-connectors.ts';
import { loadSettings, type SettingsConfig } from '../settings.ts';

type Result = ConnectorCredentialResult['result'];

/**
 * What a harness gets when its access to a connector ends during a turn: another one, as long as its person,
 * the connector and the settings are as they were. Only for the turn that runs on this very machine.
 */
export async function answerConnectorRequest(
  deps: AccessDeps & { config: SettingsConfig },
  binding: RuntimeBinding,
  { turnId, connectorId, version, refused }: ConnectorCredentialRequest,
): Promise<Result> {
  const found = await withTenant(deps.db, binding, async (trx) => {
    const session = await getSession(trx, binding, binding.sessionId);
    const turn = (await listUnfinishedTurns(trx, binding, binding.sessionId)).find(({ id }) => id === turnId);
    if (!session || !turn || !isTurnActive(turn.status) || turn.generation !== binding.generation) {
      return 'the turn is over';
    }
    const { ownerUserId: userId, harness } = session;
    const settings = await loadSettings(trx, binding, deps.config, { projectId: session.projectId, userId });
    const connector = (await listSessionConnectors(trx, binding, session.id))
      .filter(isForHarness)
      .find(({ id }) => id === connectorId);
    const isAllowed =
      connector?.harnesses.includes(harness) === true &&
      !connector.disabledAt &&
      settings['connector.allowHarness'].value;
    if (!isAllowed) return 'the session does not have the connector any more';
    return { key: { connectorId, userId, harness }, server: { name: connector.name, url: connector.url } };
  });
  if (typeof found === 'string') return { ok: false, ended: true, error: found };
  const access = await freshAccess(deps, binding, found.key, {
    server: found.server,
    unwanted: { version, refused },
    context: { sessionId: binding.sessionId, turnId },
  });
  switch (access.state) {
    case 'ok': {
      const { credential, expiresAt } = access;
      const at = expiresAt?.toISOString() ?? null;
      return { ok: true, version: access.version, credential, expiresAt: at };
    }
    case 'unavailable':
      return { ok: false, ended: false, error: access.error };
    default:
      return { ok: false, ended: true, error: 'the sign-in has ended' };
  }
}
