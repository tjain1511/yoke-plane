import type { Session } from '@yoke/contracts';
import { useState } from 'react';
import { useHasUnsavedWork } from '../../api/git-queries.ts';
import { useSessionConnectors } from '../../api/queries.ts';
import { useSessionNetworks, useSessionSecretBindings } from '../../api/secrets-queries.ts';
import type { Timeline } from '../chat/timeline.ts';
import { useMachine } from '../connect/machine-context.ts';
import { repositoriesOf } from '../git/repositories.ts';
import { connectionTrouble } from '../secrets/secrets.ts';
import type { PanelTab } from './panel-tabs.ts';

export interface Mark {
  /** How many, or only that there is something. */
  mark: number | boolean;
  label: string;
}

/** What the tabs say without being opened: only what somebody may have to do something about. */
export function useMarks(org: string, session: Session, timeline: Timeline): Partial<Record<PanelTab, Mark>> {
  const repositories = repositoriesOf(session);
  const places = repositories
    .filter(({ status }) => status === 'ready')
    .map(({ id }) => ({ sessionId: session.id, repositoryId: id }));
  const connectors = useSessionConnectors(org, session.id).data?.items ?? [];
  const networks = useSessionNetworks(org, session.id, session.machine?.status ?? null).data?.items ?? [];
  const trouble = connectionTrouble(useSessionSecretBindings(org, session.id).data?.items ?? []);
  const ports = useMachine()?.ports;
  const logins = ports?.access.data?.grants.filter(({ kind }) => kind === 'ssh') ?? [];
  // A page without its server leads nowhere.
  const waysIn = logins.length + (ports?.pages.filter(({ listens }) => listens !== false).length ?? 0);

  const answer = useHasUnsavedWork(org, places, timeline.repositorySeq);
  const [unsaved, setUnsaved] = useState(false);
  // Between two answers the last one counts, or the mark would blink.
  if (answer !== null && answer !== unsaved) setUnsaved(answer);

  const needsHelp =
    repositories.some(({ status }) => status === 'failed') ||
    connectors.some(({ needsCredential }) => needsCredential) ||
    networks.some(({ state }) => state === 'failed');
  const label = trouble ?? 'Something here does not work yet';
  return {
    ...((needsHelp || trouble !== null) && { overview: { mark: true, label } }),
    ...(unsaved && { changes: { mark: true, label: 'Some work is only on the machine' } }),
    ...(waysIn > 0 && {
      access: {
        mark: waysIn,
        label: waysIn === 1 ? '1 way in is open' : `${String(waysIn)} ways in are open`,
      },
    }),
  };
}
