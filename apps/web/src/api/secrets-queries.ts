import type {
  AwsSignInView,
  CreateSecretBinding,
  PutSecretSourceConfiguration,
  PutSessionSecretBindings,
  SecretSourceView,
  UpdateSecretSource,
} from '@yoke/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useServices } from '../services.tsx';
import type { NewSecretSource } from './secrets.ts';
import { queryKeys, useSecretCommand } from './queries.ts';

/** Below the organization like all others, so that they are forgotten with it. */
const keys = {
  sources: (org: string) => ['org', org, 'secret-sources'] as const,
  source: (org: string, id: string) => ['org', org, 'secret-sources', id] as const,
  bindings: (org: string) => ['org', org, 'secret-bindings'] as const,
  bindingList: (org: string, projectId: string | undefined) =>
    ['org', org, 'secret-bindings', projectId ?? null] as const,
  ofSession: (org: string, sessionId: string) =>
    [...queryKeys.session(org, sessionId), 'secret-bindings'] as const,
  peers: (org: string, id: string, version: number) => ['org', org, 'network-peers', id, version] as const,
  awsSignIn: (org: string, id: string, startedAt: string) =>
    ['org', org, 'aws-sign-in', id, startedAt] as const,
  awsAccounts: (org: string, id: string, signedInAt: string | null) =>
    ['org', org, 'aws-accounts', id, signedInAt] as const,
  networks: (org: string, sessionId: string) => [...queryKeys.session(org, sessionId), 'networks'] as const,
};

export function useSecretSources(org: string, { enabled = true }: { enabled?: boolean } = {}) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.sources(org),
    queryFn: ({ signal }) => api.secretSources(org, signal),
    enabled,
  });
}

export function useSecretSource(org: string, sourceId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.source(org, sourceId),
    queryFn: ({ signal }) => api.secretSource(org, sourceId, signal),
  });
}

function useStoreSource(org: string) {
  const queryClient = useQueryClient();
  return (source: SecretSourceView) => {
    queryClient.setQueryData(keys.source(org, source.id), source);
    void queryClient.invalidateQueries({ queryKey: keys.sources(org), exact: true });
    // They name their source and say whether it works, also those of a session.
    void queryClient.invalidateQueries({
      queryKey: ['org', org],
      predicate: ({ queryKey }) => queryKey.includes('secret-bindings'),
    });
  };
}

export function useCreateSecretSource(org: string) {
  const { api } = useServices();
  return useSecretCommand(
    (input: NewSecretSource) => api.createSecretSource(org, input),
    useStoreSource(org),
  );
}

export function useConfigureSecretSource(org: string, sourceId: string) {
  const { api } = useServices();
  return useSecretCommand(
    (input: PutSecretSourceConfiguration) => api.configureSecretSource(org, sourceId, input),
    useStoreSource(org),
  );
}

export function useUpdateSecretSource(org: string, sourceId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (change: UpdateSecretSource) => api.updateSecretSource(org, sourceId, change),
    onSuccess: useStoreSource(org),
  });
}

export function useCheckSecretSource(org: string, sourceId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.checkSecretSource(org, sourceId),
    onSuccess: useStoreSource(org),
  });
}

export function useRemoveSecretSource(org: string, sourceId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.removeSecretSource(org, sourceId),
    // The source itself is not read again: its page is still open, and it would answer "not found".
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.bindings(org) });
      return queryClient.invalidateQueries({ queryKey: keys.sources(org), exact: true });
    },
  });
}

/** With a project: those that count for its sessions. */
export function useSecretBindings(
  org: string,
  { projectId, enabled = true }: { projectId?: string | undefined; enabled?: boolean } = {},
) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.bindingList(org, projectId),
    queryFn: ({ signal }) => api.secretBindings(org, projectId, signal),
    enabled,
  });
}

function useForgetBindings(org: string) {
  const queryClient = useQueryClient();
  return () => {
    // Sources count their bindings.
    void queryClient.invalidateQueries({ queryKey: keys.sources(org) });
    return queryClient.invalidateQueries({ queryKey: keys.bindings(org) });
  };
}

export function useCreateSecretBinding(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (binding: CreateSecretBinding) => api.createSecretBinding(org, binding),
    onSuccess: useForgetBindings(org),
  });
}

export function useRemoveSecretBinding(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (bindingId: string) => api.removeSecretBinding(org, bindingId),
    onSuccess: useForgetBindings(org),
  });
}

/** What the next turn of a session gets. Everyone who can read the session can read this. */
export function useSessionSecretBindings(org: string, sessionId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.ofSession(org, sessionId),
    queryFn: ({ signal }) => api.sessionSecretBindings(org, sessionId, signal),
  });
}

/** Asks again how the connections are when `version` changes, which an event about one of them does. */
export function useFreshConnections(org: string, sessionId: string, version: number) {
  const queryClient = useQueryClient();
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    void queryClient.invalidateQueries({ queryKey: keys.ofSession(org, sessionId) });
    void queryClient.invalidateQueries({ queryKey: keys.sources(org), exact: true });
  }, [queryClient, org, sessionId, version]);
}

/** The keys that the server of a private network has to know. They follow its settings. */
export function useNetworkPeers(org: string, sourceId: string, version: number) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.peers(org, sourceId, version),
    queryFn: ({ signal }) => api.networkPeers(org, sourceId, signal),
  });
}

export function useStartAwsSignIn(org: string, sourceId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.startAwsSignIn(org, sourceId),
    onSuccess: useStoreSource(org),
  });
}

/** The same for a connection that is only known when somebody asks for it. */
export function useSignInToAwsAgain(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (sourceId: string) => api.startAwsSignIn(org, sourceId),
    onSuccess: useStoreSource(org),
  });
}

export function useEndAwsSignIn(org: string, sourceId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.endAwsSignIn(org, sourceId),
    onSuccess: useStoreSource(org),
  });
}

/** Asks whether the code was confirmed for as long as it is rendered. The answer is in the source. */
export function useAwsSignInPoll(org: string, sourceId: string, signIn: AwsSignInView) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const store = useStoreSource(org);
  return useQuery({
    // A new code is a new question.
    queryKey: keys.awsSignIn(org, sourceId, signIn.codeExpiresAt ?? ''),
    queryFn: async ({ signal }) => {
      const source = await api.checkAwsSignIn(org, sourceId, signal);
      if (source.signIn?.status === 'pending') queryClient.setQueryData(keys.source(org, sourceId), source);
      else store(source);
      return source.signIn;
    },
    refetchInterval: signIn.pollSeconds * 1000,
    // The person is on the page of AWS meanwhile.
    refetchIntervalInBackground: true,
    gcTime: 0,
  });
}

/** Of whoever signed in, as they were assigned to them when it is asked. */
export function useAwsAccounts(org: string, sourceId: string, signedInAt: string | null) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.awsAccounts(org, sourceId, signedInAt),
    queryFn: ({ signal }) => api.awsAccounts(org, sourceId, signal),
  });
}

export function useAwsRoles(org: string, sourceId: string, signedInAt: string | null, accountId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...keys.awsAccounts(org, sourceId, signedInAt), accountId],
    queryFn: ({ signal }) => api.awsRoles(org, sourceId, accountId, signal),
    enabled: accountId !== '',
  });
}

/** How often it is asked while a machine joins. */
const JOINING_MS = 2_000;

/** The private networks of the machine. `machineStatus` is a part of what is asked for. */
export function useSessionNetworks(org: string, sessionId: string, machineStatus: string | null) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...keys.networks(org, sessionId), machineStatus],
    queryFn: ({ signal }) => api.sessionNetworks(org, sessionId, signal),
    enabled: machineStatus !== null,
    refetchInterval: ({ state }) =>
      state.data?.items.some((network) => network.state === 'joining') ? JOINING_MS : false,
  });
}

/** The answer is from before the machine tries, so it is asked again soon after. */
function useAskNetworksLater(org: string, sessionId: string) {
  const queryClient = useQueryClient();
  return () => {
    setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: keys.networks(org, sessionId) });
    }, JOINING_MS);
  };
}

export function useJoinSessionNetworks(org: string, sessionId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.joinSessionNetworks(org, sessionId),
    onSuccess: useAskNetworksLater(org, sessionId),
  });
}

export function usePutSessionSecretBindings(org: string, sessionId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const askNetworks = useAskNetworksLater(org, sessionId);
  return useMutation({
    mutationFn: (chosen: PutSessionSecretBindings) => api.putSessionSecretBindings(org, sessionId, chosen),
    onSuccess: (bindings) => {
      queryClient.setQueryData(keys.ofSession(org, sessionId), bindings);
      askNetworks();
    },
  });
}
