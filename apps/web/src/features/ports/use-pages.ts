import type { AccessGrant, OpenPage, Session } from '@yoke/contracts';
import { toast } from '@yoke/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { queryKeys } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { useServices } from '../../services.tsx';
import { PAGE_ENDS } from './port-texts.ts';
import { explainWait } from './waiting-tab.ts';

/** Nothing tells the browser that a page has ended, so the list is asked for again. */
const REFRESH_MS = { watched: 3_000, open: 15_000 };
/** While nothing is open, for a login with a key, which nobody asked for in the browser. */
const LOGIN_REFRESH_MS = 10_000;

export interface EndedPage {
  grant: AccessGrant;
  why: string;
}

interface UsePagesOptions {
  /** Whether the person may open ports at all. */
  enabled: boolean;
  /** Whether they are on the screen. */
  watched: boolean;
  /** Changes when something on the machine starts or stops to listen. */
  portsSeq: number;
}

/** The ports of a session that are open as pages, and those that ended by themselves since. */
export function usePages(org: string, session: Session, { enabled, watched, portsSeq }: UsePagesOptions) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const isPage = ({ kind }: AccessGrant) => kind === 'page';
  const isSsh = ({ kind }: AccessGrant) => kind === 'ssh';
  const access = useQuery({
    // The same as for the terminal: another state of the machine is another answer.
    queryKey: [...queryKeys.access(org, session.id), session.status, session.machine?.status],
    queryFn: ({ signal }) => api.access(org, session.id, signal),
    enabled,
    placeholderData: (before) => before,
    // The list is on the screen for as long as the chat is, so it is not asked for when it is empty.
    refetchInterval: ({ state: { data } }) => {
      if (data?.grants.some(isPage) || (watched && data?.grants.some(isSsh))) {
        return REFRESH_MS[watched ? 'watched' : 'open'];
      }
      return watched && data?.ssh.available ? LOGIN_REFRESH_MS : false;
    },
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

  useEffect(() => {
    if (portsSeq > 0) void queryClient.invalidateQueries({ queryKey: queryKeys.access(org, session.id) });
  }, [org, portsSeq, queryClient, session.id]);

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
  const endSsh = useMutation({ mutationFn: () => api.endSsh(org, session.id), onSettled: refresh });
  const change = useMutation({
    mutationFn: ({ id, isPublic }: { id: string; isPublic: boolean }) =>
      api.changePage(org, session.id, id, { public: isPublic }),
    onSettled: refresh,
  });
  const shown = access.data?.grants.filter(isPage) ?? [];

  /** Shows what listens on a port in a new tab of the browser. */
  const visit = (port: number) => {
    const page = shown.find((one) => one.port === port && one.address !== null);
    if (page?.address) {
      window.open(page.address, '_blank', 'noopener,noreferrer');
      return;
    }
    // Now, because a browser blocks what comes later than the click.
    const tab = window.open('about:blank', '_blank');
    if (tab) {
      tab.opener = null;
      explainWait(tab, port);
    }
    open.mutate(
      { port },
      {
        onSuccess: ({ address }) => {
          if (address !== null) tab?.location.replace(address);
        },
        onError: (error) => {
          tab?.close();
          toast({
            variant: 'destructive',
            title: `Port ${String(port)} could not be opened`,
            description: sentence(errorMessage(error)),
          });
        },
      },
    );
  };
  return { access, pages: shown, ended, open, close, endSsh, change, visit };
}

export type Pages = ReturnType<typeof usePages>;
