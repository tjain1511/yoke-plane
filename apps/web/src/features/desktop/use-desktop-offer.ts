import type { DesktopOffer, Session } from '@yoke/contracts';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '../../api/queries.ts';
import { useServices } from '../../services.tsx';

/** Whether this person may open the desktop now, and how. Shares its answer with the terminal. */
export function useDesktopOffer(org: string, session: Session): DesktopOffer | undefined {
  const { api } = useServices();
  const access = useQuery({
    // Another state of the machine is another answer.
    queryKey: [...queryKeys.access(org, session.id), session.status, session.machine?.status],
    queryFn: ({ signal }) => api.access(org, session.id, signal),
    placeholderData: (before) => before,
  });
  return access.data?.desktop;
}
