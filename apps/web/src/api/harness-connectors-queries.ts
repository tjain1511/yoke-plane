import type { HarnessKind, KeepMachineSignIn } from '@yoke/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServices } from '../services.tsx';
import { queryKeys, useSecretCommand, useStoreConnector } from './queries.ts';

/** What the server at an address says about signing in. */
export function useCheckConnectorAddress(org: string) {
  const { api } = useServices();
  return useMutation({ mutationFn: (url: string) => api.checkConnectorAddress(org, url) });
}

const ASKED_FOR_MS = 5 * 60_000;

/** The same, by itself. Undefined as long as it is asked, and when it cannot be. */
export function useConnectorAddressKind(org: string, url: string | null) {
  const { api } = useServices();
  return useQuery({
    queryKey: ['org', org, 'address-kind', url],
    queryFn: () => api.checkConnectorAddress(org, url ?? ''),
    enabled: url !== null,
    staleTime: ASKED_FOR_MS,
    retry: false,
  });
}

/** Its answer is an address with a state in it, which works once. */
export function useStartConnectorHarnessSignIn(org: string, connectorId: string) {
  const { api } = useServices();
  return useSecretCommand(
    (harness: HarnessKind) => api.startConnectorHarnessSignIn(org, connectorId, harness),
    () => undefined,
  );
}

/** What is sent holds a one-time code. */
export function useFinishConnectorHarnessSignIn(org: string, connectorId: string, signInId: string) {
  const { api } = useServices();
  return useSecretCommand(
    (returnAddress: string) => api.finishConnectorHarnessSignIn(org, connectorId, signInId, returnAddress),
    useStoreConnector(org),
  );
}

/** Nobody waits for it: one that is not cancelled ends by itself. */
export function useCancelConnectorHarnessSignIn(org: string, connectorId: string) {
  const { api } = useServices();
  return (signInId: string) => {
    api.cancelConnectorHarnessSignIn(org, connectorId, signInId).catch(() => undefined);
  };
}

export function useEndConnectorHarnessSignIn(org: string, connectorId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (harness: HarnessKind) => api.endConnectorHarnessSignIn(org, connectorId, harness),
    onSuccess: useStoreConnector(org),
  });
}

/** Runs a command on the machine, so only while somebody waits for it. */
export function useMachineSignIns(org: string, sessionId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: ['org', org, 'machine-sign-ins', sessionId],
    queryFn: ({ signal }) => api.machineSignIns(org, sessionId, signal),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useKeepMachineSignIn(org: string, sessionId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (signIn: KeepMachineSignIn) => api.keepMachineSignIn(org, sessionId, signIn),
    onSuccess: ({ connectorId }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.connectors(org) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.connector(org, connectorId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.sessionConnectors(org, sessionId) });
    },
  });
}
