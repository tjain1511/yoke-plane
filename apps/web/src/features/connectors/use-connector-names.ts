import { useMemo } from 'react';
import { useConnectors, useSessionConnectors } from '../../api/queries.ts';
import { useOrg } from '../shell/org-context.ts';
import { type ConnectorNames, connectorNames } from './connectors.ts';

/**
 * Names for the calls of a session. The catalogue also knows connectors that the session had once;
 * for a viewer, who cannot read it, those keep the name that the agent uses.
 */
export function useConnectorNames(
  org: string,
  sessionId: string,
): { names: ConnectorNames; ids: ReadonlyMap<string, string> } {
  const { access } = useOrg();
  const catalogue = useConnectors(org, { enabled: access.useConnectors }).data?.items;
  const granted = useSessionConnectors(org, sessionId).data?.items;
  return useMemo(
    () => ({
      names: connectorNames(catalogue, granted),
      ids: new Map([...(catalogue ?? []), ...(granted ?? [])].map(({ name, id }) => [name, id])),
    }),
    [catalogue, granted],
  );
}
