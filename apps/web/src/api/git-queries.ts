import type {
  ConnectGitToken,
  GitHostKind,
  PullRequestText,
  PutGitApp,
  RemoveRepositoryQuery,
  RepositoryAction,
  RepositoryOperation,
  RepositoryOutcome,
  ResolveGitAddress,
  SessionRepositoryInput,
  SessionRepositoryView,
} from '@yoke/contracts';
import {
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useServices } from '../services.tsx';
import type { ApiClient } from './client.ts';
import type { RepositoryPlace } from './git.ts';
import { queryKeys, useSecretCommand } from './queries.ts';

const all = (org: string) => ['org', org, 'git'] as const;

export function useGitHosts(org: string, { enabled = true }: { enabled?: boolean } = {}) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...all(org), 'hosts'],
    queryFn: ({ signal }) => api.gitHosts(org, signal),
    enabled,
  });
}

/** `all` is for those who may see who is connected. */
export function useGitAccounts(
  org: string,
  owner: 'me' | 'all' = 'me',
  { enabled = true }: { enabled?: boolean } = {},
) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...all(org), 'accounts', owner],
    queryFn: ({ signal }) => api.gitAccounts(org, owner, signal),
    enabled,
  });
}

export function useGitApp(org: string, host: GitHostKind) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...all(org), 'app', host],
    queryFn: ({ signal }) => api.gitApp(org, host, signal),
  });
}

/** An App, an account and what can be done with a host depend on each other. */
function useReadAgain(org: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: all(org) });
}

export function usePutGitApp(org: string, host: GitHostKind) {
  const { api } = useServices();
  const readAgain = useReadAgain(org);
  return useSecretCommand(
    (input: PutGitApp) => api.putGitApp(org, host, input),
    () => void readAgain(),
  );
}

export function useRemoveGitApp(org: string, host: GitHostKind) {
  const { api } = useServices();
  return useMutation({ mutationFn: () => api.removeGitApp(org, host), onSuccess: useReadAgain(org) });
}

export function useConnectGitToken(org: string) {
  const { api } = useServices();
  const readAgain = useReadAgain(org);
  return useSecretCommand(
    (input: ConnectGitToken) => api.connectGitToken(org, input),
    () => void readAgain(),
  );
}

/** The address works once, so nothing keeps it. */
export function useStartGitConnect(org: string) {
  const { api } = useServices();
  return useSecretCommand(
    (host: GitHostKind) => api.startGitConnect(org, host),
    () => undefined,
  );
}

export function useRemoveGitAccount(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (accountId: string) => api.removeGitAccount(org, accountId),
    onSuccess: useReadAgain(org),
  });
}

/** Tries an account at its host. It may be another one afterwards: accepted again, or with another end. */
export function useCheckGitAccount(org: string, accountId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.checkGitAccount(org, accountId),
    onSettled: useReadAgain(org),
  });
}

/** The host answers these, so they are not asked for again at every look at the page. */
const FRESH_MS = 60_000;

/** Finds one by whatever somebody pasted. */
export function useResolvedGitAddress(
  org: string,
  body: ResolveGitAddress,
  { enabled }: { enabled: boolean },
) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...all(org), 'address', body],
    queryFn: ({ signal }) => api.resolveGitAddress(org, body, signal),
    enabled,
    staleTime: FRESH_MS,
    retry: false,
  });
}

export function useGitRepositories(
  org: string,
  accountId: string,
  query: string,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: [...all(org), 'repositories', accountId, query],
    queryFn: ({ pageParam, signal }) =>
      api.gitRepositories(org, accountId, { query, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    enabled,
    staleTime: FRESH_MS,
  });
}

export function useGitBranches(org: string, accountId: string, repository: string, query: string) {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: [...all(org), 'branches', accountId, repository, query],
    queryFn: ({ pageParam, signal }) =>
      api.gitBranches(org, accountId, repository, { query, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    staleTime: FRESH_MS,
  });
}

// ---------------------------------------------------------------- What a session did

const workOf = (org: string, { sessionId, repositoryId = '' }: RepositoryPlace) =>
  [...all(org), 'session', sessionId, repositoryId] as const;

const workQuery = (api: ApiClient, org: string, place: RepositoryPlace, seq: number) =>
  queryOptions({
    queryKey: [...workOf(org, place), seq],
    queryFn: ({ signal }) => api.sessionRepository(org, place, signal),
    staleTime: 0,
  });

/** Read again after every event about the repository, which `seq` counts. */
export function useSessionRepository(
  org: string,
  place: RepositoryPlace,
  seq: number,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const { api } = useServices();
  return useQuery({
    ...workQuery(api, org, place, seq),
    enabled,
    placeholderData: (previous: SessionRepositoryView | undefined) => previous,
  });
}

/** Whether something in one of them is only on the machine. Null until all have answered. */
export function useHasUnsavedWork(org: string, places: RepositoryPlace[], seq: number): boolean | null {
  const { api } = useServices();
  return useQueries({
    queries: places.map((place) => workQuery(api, org, place, seq)),
    combine: (answers) =>
      answers.some(({ isPending }) => isPending)
        ? null
        : answers.some(({ data }) => {
            const { uncommitted = 0, unpushed = 0 } = data?.changes?.counts ?? {};
            return uncommitted + unpushed > 0;
          }),
  });
}

const POLL_MS = 700;
/** Asks until the machine has answered. The API gives up for us when it does not. */
async function outcomeOf(
  api: ApiClient,
  org: string,
  place: RepositoryPlace,
  { action, idempotencyKey }: { action: RepositoryAction; idempotencyKey: string },
): Promise<RepositoryOutcome> {
  return settled(api, org, place.sessionId, await api.askRepository(org, place, action, idempotencyKey));
}

async function settled(
  api: ApiClient,
  org: string,
  sessionId: string,
  asked: RepositoryOperation,
): Promise<RepositoryOutcome> {
  let operation = asked;
  while (operation.outcome === null) {
    await new Promise((resolve) => {
      setTimeout(resolve, POLL_MS);
    });
    operation = await api.repositoryOperation(org, sessionId, operation.id);
  }
  return operation.outcome;
}

/** Has the machine do something with the repository. What it refused is an outcome, not an error. */
export function useRepositoryAction(org: string, place: RepositoryPlace) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { action: RepositoryAction; idempotencyKey: string }) =>
      outcomeOf(api, org, place, input),
    // Also after a failure: it may have happened all the same.
    onSettled: (_outcome, _error, { action }) =>
      action.kind === 'diff' ? undefined : queryClient.invalidateQueries({ queryKey: workOf(org, place) }),
  });
}

/** After the repositories of a session changed. The events of the session say the same, a bit later. */
function useReadSessionAgain(org: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: queryKeys.sessions(org) });
}

export function useAddRepository(org: string, sessionId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (input: { repository: SessionRepositoryInput; idempotencyKey: string }) =>
      api.addRepository(org, sessionId, input.repository, input.idempotencyKey),
    onSuccess: useReadSessionAgain(org),
  });
}

/** Waits for the machine only when files shall be deleted. Anything else counts at once. */
export function useRemoveRepository(org: string, sessionId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: async (input: RemoveRepositoryQuery & { repositoryId: string }) => {
      const { operation } = await api.removeRepository(org, sessionId, input);
      if (!operation || input.files === 'keep') return;
      const outcome = await settled(api, org, sessionId, operation);
      if (!outcome.ok) throw new Error(`It was removed, but its files are still there: ${outcome.error}`);
    },
    onSettled: useReadSessionAgain(org),
  });
}

function useKeepWork(org: string, place: RepositoryPlace) {
  const queryClient = useQueryClient();
  return (view: SessionRepositoryView) => {
    queryClient.setQueriesData({ queryKey: workOf(org, place) }, view);
    void queryClient.invalidateQueries({ queryKey: queryKeys.sessions(org) });
  };
}

export function useOpenPullRequest(org: string, place: RepositoryPlace) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (text: PullRequestText) => api.openPullRequest(org, place, text),
    onSuccess: useKeepWork(org, place),
  });
}

/** Asks the git host how the pull request stands. */
export function useRefreshPullRequest(org: string, place: RepositoryPlace) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.refreshPullRequest(org, place),
    onSuccess: useKeepWork(org, place),
  });
}
