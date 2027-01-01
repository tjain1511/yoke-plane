import type { PutRepositoryServers, RemoveMachineServer, Session } from '@yoke/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useServices } from '../services.tsx';

const key = (org: string, sessionId: string) => ['org', org, 'machine-servers', sessionId] as const;
/** Nothing tells the page what somebody types in a terminal, so it is asked for while somebody looks. */
const WATCH_MS = 15_000;

/** The MCP servers of the harness's own configuration, as its machine says. */
export function useMachineServers(org: string, { id, machine }: Session, watched = false) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...key(org, id), machine?.generation, machine?.status],
    queryFn: ({ signal }) => api.machineServers(org, id, signal),
    refetchInterval: ({ state }) =>
      watched && machine?.status === 'running' && state.status !== 'error' ? WATCH_MS : false,
    retry: false,
  });
}

/** Asks again when a turn has said something about them. */
export function useFreshMachineServers(org: string, sessionId: string, seq: number): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (seq > 0) void queryClient.invalidateQueries({ queryKey: key(org, sessionId) });
  }, [org, sessionId, seq, queryClient]);
}

function useChange<Body>(org: string, sessionId: string, change: (body: Body) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSettled: () => queryClient.invalidateQueries({ queryKey: key(org, sessionId) }),
  });
}

export function useRemoveMachineServer(org: string, sessionId: string) {
  const { api } = useServices();
  return useChange(org, sessionId, (body: RemoveMachineServer) =>
    api.removeMachineServer(org, sessionId, body),
  );
}

export function usePutRepositoryServers(org: string, sessionId: string) {
  const { api } = useServices();
  return useChange(org, sessionId, (body: PutRepositoryServers) =>
    api.putRepositoryServers(org, sessionId, body),
  );
}
