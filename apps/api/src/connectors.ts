import { listConnectors, listSessionConnectors, setSessionConnectors } from '@yoke/db';
import type { Resolved } from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import { ApiError, notFound } from './http/errors.ts';
import { type Action, requirePermission } from './http/tenant.ts';
import { loadSettings, refusedBy, type SettingsConfig } from './settings.ts';

export const personalConnectorRefused = (setting: Resolved): ApiError =>
  refusedBy(
    'not_allowed_by_policy',
    'personal connectors are turned off here',
    'connector.allowPersonal',
    setting,
  );

/**
 * Gives a session exactly these connectors. The caller owns the session, whose row is locked or new.
 * Each connector is one the caller may use: another user's personal one looks like none.
 */
export async function grantConnectors(
  call: Action,
  config: SettingsConfig,
  sessionId: string,
  connectorIds: readonly string[],
): Promise<void> {
  const { trx, ctx, now } = call;
  requirePermission(call, 'connector.use', { type: 'session', id: sessionId });
  const usable = new Map((await listConnectors(trx, ctx)).map((connector) => [connector.id, connector]));
  const kept = new Set((await listSessionConnectors(trx, ctx, sessionId)).map(({ id }) => id));
  const names = new Set<string>();
  const personal = (await loadSettings(trx, ctx, config))['connector.allowPersonal'];
  const connectors = connectorIds.map((id) => {
    const connector = usable.get(id);
    if (!connector) throw notFound('connector');
    if (connector.disabledAt && !kept.has(id)) {
      throw new ApiError('connector_not_allowed', `the connector "${connector.name}" is disabled`);
    }
    if (connector.ownerUserId !== null && !personal.value && !kept.has(id)) {
      throw personalConnectorRefused(personal);
    }
    if (names.has(connector.name)) {
      throw new ApiError(
        'conflict',
        `a session cannot have two connectors with the name "${connector.name}"`,
      );
    }
    names.add(connector.name);
    return connector;
  });
  const { granted, revoked } = await setSessionConnectors(trx, ctx, { sessionId, connectors, now });
  if (granted.length + revoked.length === 0) return;
  await appendUserAction(
    trx,
    {
      ...ctx,
      action: 'session.connectors',
      target: { type: 'session', id: sessionId },
      detail: { granted, revoked },
    },
    now,
  );
}
