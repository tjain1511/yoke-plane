import type { AccessGrant, OpenPage, Session } from '@yoke/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { queryKeys } from '../../api/queries.ts';
import { useServices } from '../../services.tsx';
import { PAGE_ENDS } from './port-texts.ts';

/** Nothing tells the browser that a page has ended, so the list is asked for again. */
const REFRESH_MS = { watched: 3_000, open: 15_000 };

export interface EndedPage {
  grant: AccessGrant;
  why: string;
}

interface UsePagesOptions {
  /** Whether the person may open ports at all. */
  enabled: boolean;
  /** Whether they are on the screen. */
  watched: boolean;
}

/** The ports of a session that are open as pages, and those that ended by themselves since. */
export function usePages(org: string, session: Session, { enabled, watched }: UsePagesOptions) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const isPage = ({ kind }: AccessGrant) => kind === 'page';
  const access = useQuery({
    // The same as for the terminal: another state of the machine is another answer.
    queryKey: [...queryKeys.access(org, session.id), session.status, session.machine?.status],
    queryFn: ({ signal }) => api.access(org, session.id, signal),
    enabled,
    placeholderData: (before) => before,
    // The list is on the screen for as long as the chat is, so it is not asked for when it is empty.
    refetchInterval: ({ state }) =>
      state.data?.grants.some(isPage) ? REFRESH_MS[watched ? 'watched' : 'open'] : false,
  });
  const pages = access.isPlaceholderData ? undefined : access.data?.grants.filter(isPage);

  const [ended, setEnded] = useState<EndedPage[]>([]);
  const known = useRef(new Map<string, AccessGrant>());
  useEffect(() => {
    if (!pages) return;
    const before = known.current;
    known.current = new Map(pages.map((page) => [page.id, page]));
    for (const page of before.values()) {
      if (known.current.has(page.id)) continue;
      api.accessGrant(org, session.id, page.id).then(
        ({ endReason }) => {
          setEnded((all) => [...all, { grant: page, why: PAGE_ENDS[endReason ?? 'expired'] }]);
        },
        // The session itself is out of reach then, and its page says so.
        () => undefined,
      );
    }
  }, [api, org, pages, session.id]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.access(org, session.id) });
  const open = useMutation({
    mutationFn: (body: OpenPage) => api.openPage(org, session.id, body),
    onSuccess: ({ port }) => {
      setEnded((all) => all.filter(({ grant }) => grant.port !== port));
    },
    // Also after a refusal, which may have changed what is possible.
    onSettled: refresh,
  });
  const close = useMutation({
    mutationFn: (page: AccessGrant) => api.endAccess(org, session.id, page.id),
    onSuccess: ({ id }) => {
      known.current.delete(id);
    },
    onSettled: refresh,
  });
  return { access, pages: access.data?.grants.filter(isPage) ?? [], ended, open, close };
}

export type Pages = ReturnType<typeof usePages>;
