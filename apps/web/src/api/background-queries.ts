import type { Activity, Session } from '@yoke/contracts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServices } from '../services.tsx';

export const backgroundKey = (org: string, sessionId: string) =>
  ['org', org, 'background', sessionId] as const;

/** Nothing tells the page what runs on the machine, so it is asked for again while somebody looks. */
const PROCESSES_MS = 10_000;
const OUTPUT_MS = 2_000;
/** What is on the page. A download has more. */
const SHOWN_BYTES = 64 * 1024;

/** What the harness left running, as the machine sees it. */
export function useProcesses(org: string, session: Session) {
  const { api } = useServices();
  const { machine } = session;
  const isRunning = machine?.status === 'running';
  return useQuery({
    queryKey: [...backgroundKey(org, session.id), 'processes', machine?.generation],
    queryFn: ({ signal }) => api.processes(org, session.id, signal),
    enabled: isRunning,
    // The last answer stays while the machine sleeps, when nothing of it runs or listens.
    select: (page) => (isRunning ? page : { ...page, items: [] }),
    // A machine from before there were such questions does not learn to answer them.
    refetchInterval: ({ state }) => (state.status === 'error' ? false : PROCESSES_MS),
    retry: false,
  });
}

export function useStopProcess(org: string, sessionId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (processId: string) => api.stopProcess(org, sessionId, processId),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: [...backgroundKey(org, sessionId), 'processes'] }),
  });
}

/** What a command writes, for as long as its turn goes on. */
export function useActivityOutput(
  org: string,
  sessionId: string,
  { turnId, id, status }: Activity,
  { enabled, follow }: { enabled: boolean; follow: boolean },
) {
  const { api } = useServices();
  return useQuery({
    // Once more when it has ended, for the last lines.
    queryKey: [...backgroundKey(org, sessionId), 'output', turnId, id, status],
    queryFn: ({ signal }) =>
      api.activityOutput(org, sessionId, { turnId, id }, { bytes: SHOWN_BYTES, signal }),
    enabled,
    refetchInterval: ({ state }) =>
      follow && status === 'running' && state.status !== 'error' ? OUTPUT_MS : false,
    placeholderData: keepPreviousData,
    retry: false,
  });
}
