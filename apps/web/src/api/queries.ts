import type {
  AnswerApproval,
  ConnectorDetail,
  CreateConnector,
  CreateHarnessAccount,
  HarnessSignInAnswer,
  StartHarnessSignIn,
  CreateProject,
  CreateProviderProfile,
  CreateProviderProfileVersion,
  CreateSession,
  Me,
  MoveSession,
  ProviderProfileDetail,
  PutConnectorOAuth,
  PutConnectorToolRule,
  Session,
  SessionListItem,
  UpdateConnector,
  UpdateSession,
} from '@yoke/contracts';
import {
  type InfiniteData,
  keepPreviousData,
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { useServices } from '../services.tsx';
import { ApiError } from './api-error.ts';
import type { SessionFilter, SessionPage } from './client.ts';
import { openTurn } from './stored-events.ts';

/** Every tenant key starts with the organization, so one tenant's data cannot answer for another. */
export const queryKeys = {
  me: ['me'] as const,
  org: (org: string) => ['org', org] as const,
  projects: (org: string) => ['org', org, 'projects'] as const,
  sessionDefaults: (org: string, projectId: string | undefined) =>
    ['org', org, 'session-defaults', projectId ?? null] as const,
  sessions: (org: string) => ['org', org, 'sessions'] as const,
  sessionList: (org: string, query: SessionFilter) => ['org', org, 'sessions', query] as const,
  session: (org: string, sessionId: string) => ['org', org, 'session', sessionId] as const,
  sessionDeletions: (org: string, owner: 'me' | 'all') => ['org', org, 'session-deletions', owner] as const,
  sshKeys: () => ['ssh-keys'] as const,
  access: (org: string, sessionId: string) => ['org', org, 'access', sessionId] as const,
  providerProfiles: (org: string) => ['org', org, 'provider-profiles'] as const,
  providerRegions: (org: string) => ['org', org, 'provider-regions'] as const,
  providerProfile: (org: string, profileId: string) => ['org', org, 'provider-profiles', profileId] as const,
  harnesses: (org: string) => ['org', org, 'harnesses'] as const,
  accountLimits: (org: string) => ['org', org, 'account-limits'] as const,
  harnessModels: (org: string, projectId: string | undefined) =>
    ['org', org, 'harness-models', projectId ?? null] as const,
  harnessAccounts: (org: string) => ['org', org, 'harness-accounts'] as const,
  connectors: (org: string) => ['org', org, 'connectors'] as const,
  connector: (org: string, connectorId: string) => ['org', org, 'connectors', connectorId] as const,
  sessionConnectors: (org: string, sessionId: string) =>
    ['org', org, 'session', sessionId, 'connectors'] as const,
  audit: (org: string, cursor: string | undefined) => ['org', org, 'audit', cursor ?? null] as const,
};

const MAX_RETRIES = 2;

/** A request the server refused gets the same answer again, so only failures to answer are retried. */
export const shouldRetry = (failures: number, error: Error) =>
  failures < MAX_RETRIES && error instanceof ApiError && (error.code === 'network' || error.status >= 500);

export const createQueryClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: shouldRetry, staleTime: 5_000 } } });

export function useMe() {
  const { api } = useServices();
  return useQuery({ queryKey: queryKeys.me, queryFn: ({ signal }) => api.me(signal), staleTime: 60_000 });
}

export function useSwitchOrganization() {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (slug: string) => api.setActiveOrganization(slug),
    onSuccess: (_result, slug) => {
      queryClient.setQueryData<Me | null>(
        queryKeys.me,
        (me) => me && { ...me, activeOrganizationSlug: slug },
      );
    },
  });
}

/** Forgets the data of every other tenant, however the person came to this one. */
export function useForgetOtherOrganizations(org: string) {
  const queryClient = useQueryClient();
  // An effect, because by then the pages of the previous organization are gone and ask no more.
  useEffect(() => {
    queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] === 'org' && queryKey[1] !== org });
  }, [queryClient, org]);
}

export function useSignOut() {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.signOut(),
    onSuccess: () => {
      // First, so that the signed-in pages go away and cannot fill the cache again.
      queryClient.setQueryData<Me | null>(queryKeys.me, null);
      queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'me' });
    },
  });
}

export function useProjects(org: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.projects(org),
    queryFn: ({ signal }) => api.projects(org, signal),
  });
}

export function useCreateProject(org: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (project: CreateProject) => api.createProject(org, project),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.projects(org) }),
  });
}

/** Machines change state on their own, and the list has no event stream. */
const SESSION_LIST_REFRESH_MS = 15_000;

export function useSessions(org: string, query: SessionFilter) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.sessionList(org, query),
    queryFn: ({ signal }) => api.sessions(org, query, signal),
    refetchInterval: SESSION_LIST_REFRESH_MS,
  });
}

const SIDEBAR_PAGE = 50;
/** What the API gives at once. Whoever pins more finds the rest under all sessions. */
const PINNED_LIMIT = 100;

/** The person's own open sessions for the sidebar: the pinned ones, and the others page by page. */
export function useSidebarSessions(org: string) {
  const { api } = useServices();
  const pinned = useSessions(org, { owner: 'me', status: 'open', pinned: 'only', limit: PINNED_LIMIT });
  const query: SessionFilter = { owner: 'me', status: 'open', pinned: 'without', limit: SIDEBAR_PAGE };
  const others = useInfiniteQuery({
    queryKey: queryKeys.sessionList(org, query),
    queryFn: ({ pageParam, signal }) => api.sessions(org, { ...query, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
    refetchInterval: SESSION_LIST_REFRESH_MS,
  });
  return { pinned, others };
}

/** By words of the title, also archived ones. Shows the previous answer until the next one is there. */
export function useFoundSessions(org: string, words: string) {
  const { api } = useServices();
  const query: SessionFilter = words
    ? { owner: 'me', search: words, limit: 20 }
    : { owner: 'me', status: 'open', limit: 8 };
  return useQuery({
    queryKey: queryKeys.sessionList(org, query),
    queryFn: ({ signal }) => api.sessions(org, query, signal),
    placeholderData: keepPreviousData,
  });
}

/** Asks for every list of sessions on the page again. */
export function useRefreshSessionLists(org: string) {
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: queryKeys.sessions(org) }),
    [queryClient, org],
  );
}

type SessionLists = SessionPage | InfiniteData<SessionPage>;

const onEachPage = (data: SessionLists, change: (page: SessionPage, index: number) => SessionPage) =>
  'pages' in data ? { ...data, pages: data.pages.map(change) } : change(data, 0);

const itemsOf = (data: SessionLists) =>
  'pages' in data ? data.pages.flatMap(({ items }) => items) : data.items;

/**
 * Shows a change in every loaded list before the server has answered, where there is no doubt about the
 * outcome. Returns how to take it back.
 */
function useExpectInLists(org: string) {
  const queryClient = useQueryClient();
  return async (change: (page: SessionPage, query: SessionFilter, index: number) => SessionPage) => {
    const filter = { queryKey: queryKeys.sessions(org) };
    // An answer from before the change would undo it.
    await queryClient.cancelQueries(filter);
    const before = queryClient.getQueriesData<SessionLists>(filter);
    for (const [key, data] of before) {
      const query = key.at(-1) as SessionFilter;
      if (data)
        queryClient.setQueryData(
          key,
          onEachPage(data, (page, index) => change(page, query, index)),
        );
    }
    return () => {
      for (const [key, data] of before) queryClient.setQueryData(key, data);
    };
  };
}

/** Rows are sorted by their activity, the newest first. */
const withSession = (items: SessionListItem[], session: SessionListItem) =>
  [...items.filter(({ id }) => id !== session.id), session].sort((a, b) =>
    b.lastActivityAt.localeCompare(a.lastActivityAt),
  );

export function usePinSession(org: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const expect = useExpectInLists(org);
  return useMutation({
    mutationFn: ({ sessionId, pinned }: { sessionId: string; pinned: boolean }) =>
      api.setSessionPinned(org, sessionId, pinned),
    onMutate: ({ sessionId, pinned }) => {
      const session = queryClient
        .getQueriesData<SessionLists>({ queryKey: queryKeys.sessions(org) })
        .flatMap(([, data]) => (data ? itemsOf(data) : []))
        .find(({ id }) => id === sessionId);
      const myId = queryClient.getQueryData<Me | null>(queryKeys.me)?.user.id;
      return expect((page, query, index) => {
        if (query.pinned === undefined) {
          return {
            ...page,
            items: page.items.map((item) => (item.id === sessionId ? { ...item, pinned } : item)),
          };
        }
        const others = page.items.filter(({ id }) => id !== sessionId);
        // It may come from a list that shows more than this one, such as the archived ones of everybody.
        const belongs =
          session !== undefined &&
          (query.pinned === 'only') === pinned &&
          (query.status === undefined || query.status === session.status) &&
          (query.owner === 'all' || session.ownerUserId === myId);
        return {
          ...page,
          items: belongs && index === 0 ? withSession(others, { ...session, pinned }) : others,
        };
      });
    },
    onError: (_error, _change, takeBack) => {
      takeBack?.();
    },
    onSettled: useRefreshSessionLists(org),
  });
}

/** Whether the person keeps the session at the top of their list. Undefined while nobody knows. */
export function useIsPinned(org: string, { id, status }: Session, isMine: boolean): boolean | undefined {
  // For their own open ones, this is what the sidebar has asked for already.
  const pinned = useSessions(org, {
    ...{ owner: isMine ? 'me' : 'all', status, pinned: 'only', limit: PINNED_LIMIT },
  });
  return pinned.data?.items.some((session) => session.id === id);
}

/** Takes the mark of a new answer away at once, in every list that is loaded. */
export function useMarkSessionSeen(org: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const { mutate } = useMutation({
    mutationFn: (sessionId: string) => api.markSessionSeen(org, sessionId),
    onSuccess: (_result, sessionId) => {
      const read = (page: SessionPage): SessionPage => ({
        ...page,
        items: page.items.map((item) => (item.id === sessionId ? { ...item, unread: false } : item)),
      });
      queryClient.setQueriesData<SessionLists>(
        { queryKey: queryKeys.sessions(org) },
        (data) => data && onEachPage(data, read),
      );
    },
  });
  return mutate;
}

export function useSession(org: string, sessionId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.session(org, sessionId),
    queryFn: ({ signal }) => api.session(org, sessionId, signal),
  });
}

/** The limits and the provider a session created now would get, in a project. */
export function useSessionDefaults(org: string, projectId: string | undefined, { enabled = true } = {}) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.sessionDefaults(org, projectId),
    queryFn: ({ signal }) => api.sessionDefaults(org, projectId, signal),
    enabled,
  });
}

function useStoreSession(org: string) {
  const queryClient = useQueryClient();
  return (session: Session) => {
    queryClient.setQueryData(queryKeys.session(org, session.id), session);
    void queryClient.invalidateQueries({ queryKey: queryKeys.sessions(org) });
  };
}

export function useCreateSession(org: string) {
  const { api } = useServices();
  const store = useStoreSession(org);
  return useMutation({
    mutationFn: ({ input, idempotencyKey }: { input: CreateSession; idempotencyKey: string }) =>
      api.createSession(org, input, idempotencyKey),
    onSuccess: store,
  });
}

/** Another title, or open or archived. The lists show it at once. */
export function useUpdateSession(org: string) {
  const { api } = useServices();
  const store = useStoreSession(org);
  const expect = useExpectInLists(org);
  const refresh = useRefreshSessionLists(org);
  return useMutation({
    mutationFn: ({ sessionId, change }: { sessionId: string; change: UpdateSession }) =>
      api.updateSession(org, sessionId, change),
    onMutate: ({ sessionId, change: { title, status } }) =>
      expect((page, query) => ({
        ...page,
        items: page.items.flatMap((item) => {
          if (item.id !== sessionId) return item;
          const leaves = status !== undefined && query.status !== undefined && query.status !== status;
          return leaves ? [] : { ...item, ...(title !== undefined && { title }), ...(status && { status }) };
        }),
      })),
    onSuccess: store,
    onError: (_error, _change, takeBack) => {
      takeBack?.();
      void refresh();
    },
  });
}

export function useEndSession(org: string, sessionId: string) {
  const { api } = useServices();
  const store = useStoreSession(org);
  return useMutation({ mutationFn: () => api.endSession(org, sessionId), onSuccess: store });
}

/** What to look at again once sessions were deleted. Nothing remembered of their pages is of use any more. */
function useForgetSessions(org: string) {
  const queryClient = useQueryClient();
  return (sessionIds: readonly string[]) => {
    for (const sessionId of sessionIds) {
      // The page of one that is open asks for nothing more, and is left.
      queryClient.removeQueries({ queryKey: queryKeys.session(org, sessionId), type: 'inactive' });
    }
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.sessions(org) }),
      queryClient.invalidateQueries({ queryKey: ['org', org, 'session-deletions'] }),
    ]);
  };
}

/** Deletes a session for good. */
export function useDeleteSession(org: string) {
  const { api } = useServices();
  const forget = useForgetSessions(org);
  return useMutation({
    mutationFn: (sessionId: string) => api.deleteSession(org, sessionId),
    onSuccess: (_answer, sessionId) => {
      void forget([sessionId]);
    },
  });
}

/** How often to look whether the machines of deleted sessions are gone. */
const DELETING_POLL_MS = 5_000;

export function useSessionDeletions(org: string, owner: 'me' | 'all') {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.sessionDeletions(org, owner),
    queryFn: ({ signal }) => api.sessionDeletions(org, owner, signal),
    refetchInterval: ({ state }) => (state.data?.deleting ? DELETING_POLL_MS : false),
  });
}

/** Every session of a list, on all its pages. */
export function useAllSessions(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: async (query: Omit<SessionFilter, 'cursor' | 'limit'>) => {
      const found = new Map<string, SessionListItem>();
      let cursor: string | undefined;
      do {
        const { items, nextCursor } = await api.sessions(org, { ...query, limit: 100, cursor });
        // One that was used meanwhile can come twice.
        for (const item of items) found.set(item.id, item);
        cursor = nextCursor ?? undefined;
      } while (cursor !== undefined);
      return [...found.values()];
    },
  });
}

/** Wakes the machine of a session without a message, or has a new one started. */
export function useWakeMachine(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: ({ sessionId, startNew }: { sessionId: string; startNew: boolean }) =>
      api.wakeMachine(org, sessionId, { startNew }, crypto.randomUUID()),
    onSuccess: useStoreSession(org),
  });
}

export function usePauseMachine(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (sessionId: string) => api.pauseMachine(org, sessionId),
    onSuccess: useStoreSession(org),
  });
}

/** The harness still works although it was asked to stop. */
export class NotStopped extends Error {}

/** How long a harness may take to stop, and how often to look. */
const STOPPING = { forMs: 30_000, everyMs: 500 };

/** Lets the agent forget the conversation. `stop`: what it does now ends first, and so does what waits. */
export function useClearConversation(org: string) {
  const { api } = useServices();
  const stopAll = async (sessionId: string) => {
    const asked = new Set<string>();
    for (const until = Date.now() + STOPPING.forMs; Date.now() < until;) {
      const turnId = openTurn((await api.timeline(org, sessionId)).items);
      if (turnId === undefined) return;
      if (!asked.has(turnId)) await api.interruptTurn(org, sessionId, turnId);
      asked.add(turnId);
      await new Promise((resolve) => setTimeout(resolve, STOPPING.everyMs));
    }
    throw new NotStopped('The agent did not stop in time. Try again in a moment.');
  };
  return useMutation({
    mutationFn: async ({ sessionId, stop }: { sessionId: string; stop: boolean }) => {
      if (stop) await stopAll(sessionId);
      return api.clearConversation(org, sessionId, crypto.randomUUID());
    },
    onSettled: useRefreshSessionLists(org),
  });
}

/** Stops the turn at work, or takes back the one that waits. Says whether there was one. */
export function useStopTurn(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: async (sessionId: string) => {
      // A list does not name the turn, but the latest events of the session do.
      const turnId = openTurn((await api.timeline(org, sessionId)).items);
      if (turnId === undefined) return false;
      await api.interruptTurn(org, sessionId, turnId);
      return true;
    },
    onSettled: useRefreshSessionLists(org),
  });
}

export type SessionsChange = 'pin' | 'unpin' | 'archive' | 'reopen' | 'end' | 'delete';

/** It belongs to somebody else, or is gone already. */
export class SessionNotDeleted extends Error {}

export interface SessionsChanged {
  changed: SessionListItem[];
  refused: { session: SessionListItem; error: unknown }[];
}

/** Few enough to leave room for what else the page asks for. */
const CHANGES_AT_ONCE = 4;
/** Sessions that are deleted with one request. Few enough to show how far it is. */
const DELETED_AT_ONCE = 50;

/** The same change to several sessions. One that is refused does not stop the others. */
export function useChangeSessions(org: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const forget = useForgetSessions(org);
  const send: Record<Exclude<SessionsChange, 'delete'>, (sessionId: string) => Promise<unknown>> = {
    pin: (sessionId) => api.setSessionPinned(org, sessionId, true),
    unpin: (sessionId) => api.setSessionPinned(org, sessionId, false),
    archive: (sessionId) => api.updateSession(org, sessionId, { status: 'archived' }),
    reopen: (sessionId) => api.updateSession(org, sessionId, { status: 'open' }),
    end: (sessionId) => api.endSession(org, sessionId),
  };
  return useMutation({
    mutationFn: async ({
      change,
      sessions,
      onProgress,
    }: {
      change: SessionsChange;
      sessions: readonly SessionListItem[];
      onProgress: (done: number) => void;
    }): Promise<SessionsChanged> => {
      const waiting = [...sessions];
      const errors = new Map<string, unknown>();
      let done = 0;
      const remove = async () => {
        while (waiting.length > 0) {
          const ids = waiting.splice(0, DELETED_AT_ONCE).map(({ id }) => id);
          try {
            const { refused } = await api.deleteSessions(org, ids);
            for (const { sessionId } of refused) errors.set(sessionId, new SessionNotDeleted());
          } catch (error) {
            for (const id of ids) errors.set(id, error);
          }
          done += ids.length;
          onProgress(done);
        }
      };
      const work = async (change: Exclude<SessionsChange, 'delete'>) => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          try {
            await send[change](next.id);
          } catch (error) {
            errors.set(next.id, error);
          }
          done += 1;
          onProgress(done);
        }
      };
      if (change === 'delete') {
        await remove();
        await forget(sessions.filter(({ id }) => !errors.has(id)).map(({ id }) => id));
      } else await Promise.all(Array.from({ length: CHANGES_AT_ONCE }, () => work(change)));
      return {
        changed: sessions.filter(({ id }) => !errors.has(id)),
        refused: sessions
          .filter(({ id }) => errors.has(id))
          .map((session) => ({ session, error: errors.get(session.id) })),
      };
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.sessions(org) }),
        // Also what is remembered of the pages of these sessions.
        queryClient.invalidateQueries({ queryKey: ['org', org, 'session'] }),
      ]),
  });
}

export function useMoveSession(org: string, sessionId: string) {
  const { api } = useServices();
  const store = useStoreSession(org);
  return useMutation({
    mutationFn: ({ input, idempotencyKey }: { input: MoveSession; idempotencyKey: string }) =>
      api.moveSession(org, sessionId, input, idempotencyKey),
    onSuccess: store,
  });
}

export function useAudit(org: string, cursor: string | undefined) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.audit(org, cursor),
    queryFn: ({ signal }) => api.audit(org, cursor, signal),
  });
}

interface Outcome<T> {
  onSuccess: (result: T) => void;
  onError?: (error: unknown) => void;
}

/**
 * `useMutation` for a command that carries a credential. The mutation cache keeps the input of every
 * command for a while, so this one hands it to the API and keeps nothing.
 */
export function useSecretCommand<Input, T>(send: (input: Input) => Promise<T>, store: (result: T) => void) {
  const [state, setState] = useState<{ isPending: boolean; error: unknown }>({
    isPending: false,
    error: null,
  });
  const run = async (input: Input, { onSuccess, onError }: Outcome<T>) => {
    setState({ isPending: true, error: null });
    let result: T;
    try {
      result = await send(input);
    } catch (error) {
      setState({ isPending: false, error });
      onError?.(error);
      return;
    }
    setState({ isPending: false, error: null });
    store(result);
    onSuccess(result);
  };
  return { ...state, run };
}

/** The worker cleans up on its own, and the list has no event stream. */
const REMOVAL_REFRESH_MS = 10_000;

export function useProviderProfiles(org: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.providerProfiles(org),
    queryFn: ({ signal }) => api.providerProfiles(org, signal),
    refetchInterval: ({ state }) => (state.data?.removing.length ? REMOVAL_REFRESH_MS : false),
  });
}

/** How far away the regions are does not change while somebody fills in a form. */
export function useProviderRegions(org: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.providerRegions(org),
    queryFn: ({ signal }) => api.providerRegions(org, signal),
    staleTime: Infinity,
  });
}

export function useProviderProfile(org: string, profileId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.providerProfile(org, profileId),
    queryFn: ({ signal }) => api.providerProfile(org, profileId, signal),
  });
}

function useStoreProfile(org: string) {
  const queryClient = useQueryClient();
  return (profile: ProviderProfileDetail) => {
    queryClient.setQueryData(queryKeys.providerProfile(org, profile.id), profile);
    void queryClient.invalidateQueries({ queryKey: queryKeys.providerProfiles(org), exact: true });
  };
}

export function useCreateProviderProfile(org: string) {
  const { api } = useServices();
  return useSecretCommand(
    (input: CreateProviderProfile) => api.createProviderProfile(org, input),
    useStoreProfile(org),
  );
}

export function useRenameProviderProfile(org: string, profileId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (name: string) => api.updateProviderProfile(org, profileId, { name }),
    onSuccess: useStoreProfile(org),
  });
}

/** Null removes the note. */
export function useSetProviderProfileNote(org: string, profileId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (note: string | null) => api.updateProviderProfile(org, profileId, { note }),
    onSuccess: useStoreProfile(org),
  });
}

export function useAddProviderProfileVersion(org: string, profileId: string) {
  const { api } = useServices();
  return useSecretCommand(
    (input: CreateProviderProfileVersion) => api.addProviderProfileVersion(org, profileId, input),
    useStoreProfile(org),
  );
}

export function useValidateProviderProfile(org: string, profileId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (version: number) => api.validateProviderProfile(org, profileId, version),
    onSuccess: useStoreProfile(org),
  });
}

export function useEnableProviderProfile(org: string, profileId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (version: number) => api.enableProviderProfile(org, profileId, version),
    onSuccess: useStoreProfile(org),
  });
}

export function useDisableProviderProfile(org: string, profileId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.disableProviderProfile(org, profileId),
    onSuccess: useStoreProfile(org),
  });
}

/** The profile itself is not read again: its page is still open, and it would answer "not found". */
function useForgetProfile(org: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: queryKeys.providerProfiles(org), exact: true });
}

export function useDeleteProviderProfile(org: string, profileId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.deleteProviderProfile(org, profileId),
    onSuccess: useForgetProfile(org),
  });
}

export function useRemoveProviderProfileNow(org: string, profileId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.removeProviderProfileNow(org, profileId),
    // Also after a refusal: the cleanup may have finished in the meantime.
    onSettled: useForgetProfile(org),
  });
}

/** The harnesses of this installation, with the accounts the person can use for each. */
export function useHarnesses(org: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.harnesses(org),
    queryFn: ({ signal }) => api.harnesses(org, signal),
  });
}

/** The models to choose from in a project; without one, by what the organization says. */
export function useHarnessModels(org: string, projectId?: string, { enabled = true } = {}) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.harnessModels(org, projectId),
    queryFn: ({ signal }) => api.harnessModels(org, projectId, signal),
    enabled,
    // Settings decide what is on it, and those change rarely.
    staleTime: 60_000,
  });
}

export function useHarnessAccounts(org: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.harnessAccounts(org),
    queryFn: ({ signal }) => api.harnessAccounts(org, signal),
  });
}

function useForgetHarnessAccounts(org: string) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.harnessAccounts(org) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.harnesses(org) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.accountLimits(org) });
  };
}

export function useCreateHarnessAccount(org: string) {
  const { api } = useServices();
  return useSecretCommand(
    (input: CreateHarnessAccount) => api.createHarnessAccount(org, input),
    useForgetHarnessAccounts(org),
  );
}

export function useRotateHarnessAccount(org: string, accountId: string) {
  const { api } = useServices();
  return useSecretCommand(
    (credential: string) => api.rotateHarnessAccount(org, accountId, credential),
    useForgetHarnessAccounts(org),
  );
}

/** Its answer is an address with a state in it, which works once. */
export function useStartHarnessSignIn(org: string) {
  const { api } = useServices();
  return useSecretCommand(
    (input: StartHarnessSignIn) => api.startHarnessSignIn(org, input),
    () => undefined,
  );
}

export function useAnswerHarnessSignIn(org: string, signInId: string) {
  const { api } = useServices();
  return useSecretCommand(
    (input: HarnessSignInAnswer) => api.answerHarnessSignIn(org, signInId, input),
    useForgetHarnessAccounts(org),
  );
}

/** Nobody waits for it: one that is not cancelled ends by itself. */
export function useCancelHarnessSignIn(org: string) {
  const { api } = useServices();
  return (signInId: string) => {
    api.cancelHarnessSignIn(org, signInId).catch(() => undefined);
  };
}

export function useRemoveHarnessAccount(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (accountId: string) => api.removeHarnessAccount(org, accountId),
    onSuccess: useForgetHarnessAccounts(org),
  });
}

/** The shared connectors and the person's own. Only for those who may use connectors. */
export function useConnectors(org: string, { enabled = true }: { enabled?: boolean } = {}) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.connectors(org),
    queryFn: ({ signal }) => api.connectors(org, signal),
    enabled,
  });
}

export function useConnector(org: string, connectorId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.connector(org, connectorId),
    queryFn: ({ signal }) => api.connector(org, connectorId, signal),
  });
}

export function useStoreConnector(org: string) {
  const queryClient = useQueryClient();
  return (connector: ConnectorDetail) => {
    queryClient.setQueryData(queryKeys.connector(org, connector.id), connector);
    void queryClient.invalidateQueries({ queryKey: queryKeys.connectors(org), exact: true });
  };
}

export function useCreateConnector(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: ({ input, idempotencyKey }: { input: CreateConnector; idempotencyKey: string }) =>
      api.createConnector(org, input, idempotencyKey),
    onSuccess: useStoreConnector(org),
  });
}

export function useUpdateConnector(org: string, connectorId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const store = useStoreConnector(org);
  return useMutation({
    mutationFn: (change: UpdateConnector) => api.updateConnector(org, connectorId, change),
    // One after the other, so that the last choice is the one that stays.
    scope: { id: `connector-${connectorId}` },
    onSuccess: (connector) => {
      store(connector);
      // Sessions show its name and status too.
      void queryClient.invalidateQueries({
        queryKey: ['org', org, 'session'],
        predicate: ({ queryKey }) => queryKey[4] === 'connectors',
      });
    },
  });
}

export function useRemoveConnector(org: string, connectorId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.removeConnector(org, connectorId),
    // The connector itself is not read again: its page is still open, and it would answer "not found".
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.connectors(org), exact: true }),
  });
}

export function usePutConnectorCredential(org: string, connectorId: string) {
  const { api } = useServices();
  return useSecretCommand(
    (credential: string) => api.putConnectorCredential(org, connectorId, credential),
    useStoreConnector(org),
  );
}

export function useRemoveConnectorCredential(org: string, connectorId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.removeConnectorCredential(org, connectorId),
    onSuccess: useStoreConnector(org),
  });
}

/** The answer works once, for one person, so it goes to the caller and into no cache. */
export function useStartConnectorSignIn(org: string, connectorId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useSecretCommand(
    () => api.startConnectorSignIn(org, connectorId),
    // Starting finds the server, and can register the platform there.
    () => void queryClient.invalidateQueries({ queryKey: queryKeys.connector(org, connectorId) }),
  );
}

export function usePutConnectorOAuth(org: string, connectorId: string) {
  const { api } = useServices();
  return useSecretCommand(
    (input: PutConnectorOAuth) => api.putConnectorOAuth(org, connectorId, input),
    useStoreConnector(org),
  );
}

export function useRefreshConnector(org: string, connectorId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.refreshConnector(org, connectorId),
    onSuccess: useStoreConnector(org),
  });
}

export function usePutConnectorToolRule(org: string, connectorId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (rule: PutConnectorToolRule) => api.putConnectorToolRule(org, connectorId, rule),
    // One after the other, so that the last choice is the one that stays.
    scope: { id: `connector-${connectorId}` },
    onSuccess: useStoreConnector(org),
  });
}

export function useAnswerApproval(org: string, sessionId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useCallback(
    async (approvalId: string, answer: AnswerApproval) => {
      await api.answerApproval(org, sessionId, approvalId, answer);
      // It is a rule of the connector now, which a page may show.
      if (answer.remember === 'always') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.connectors(org) });
      }
    },
    [api, queryClient, org, sessionId],
  );
}

/** What the agent of a session can reach. Everyone who can read the session can read this. */
export function useSessionConnectors(org: string, sessionId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.sessionConnectors(org, sessionId),
    queryFn: ({ signal }) => api.sessionConnectors(org, sessionId, signal),
  });
}

export function usePutSessionConnectors(org: string, sessionId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (connectorIds: string[]) => api.putSessionConnectors(org, sessionId, connectorIds),
    onSuccess: (connectors) => {
      queryClient.setQueryData(queryKeys.sessionConnectors(org, sessionId), connectors);
    },
  });
}
