import type { Session } from '@yoke/contracts';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '../../api/queries.ts';
import { accessOf } from '../../lib/access.ts';
import { useServices } from '../../services.tsx';
import { useOrg } from '../shell/org-context.ts';

/** Whether this person can have a terminal in the session now, and otherwise why not. */
export function useTerminalAccess(org: string, session: Session) {
  const { api } = useServices();
  const { organization } = useOrg();
  return useQuery({
    // Another state of the machine is another answer.
    queryKey: [...queryKeys.access(org, session.id), session.status, session.machine?.status],
    queryFn: ({ signal }) => api.access(org, session.id, signal),
    enabled: accessOf(organization.role).openAccess,
    placeholderData: (before) => before,
  }).data?.terminal;
}
