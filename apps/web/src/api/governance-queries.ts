import type {
  AccountLimits,
  CreateInvitation,
  Role,
  RollbackSettings,
  SettingChange,
  SettingsView,
} from '@yoke/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServices } from '../services.tsx';
import type { SettingsPlace, UsageFilter } from './governance.ts';
import { queryKeys } from './queries.ts';

const keys = {
  settings: (org: string, place: SettingsPlace) => [...queryKeys.org(org), 'settings', place] as const,
  history: (org: string, place: SettingsPlace) => [...queryKeys.org(org), 'settings-history', place] as const,
  usage: (org: string, filter: UsageFilter) => [...queryKeys.org(org), 'usage', filter] as const,
  sessionUsage: (org: string, sessionId: string) =>
    [...queryKeys.org(org), 'session', sessionId, 'usage'] as const,
  accountLimits: (org: string, owner: 'me' | 'all') => [...queryKeys.accountLimits(org), owner] as const,
  liveLimits: (org: string, accountId: string) => [...queryKeys.org(org), 'live-limits', accountId] as const,
  members: (org: string) => [...queryKeys.org(org), 'members'] as const,
  invitations: (org: string) => [...queryKeys.org(org), 'invitations'] as const,
};

export function useSettings(org: string, place: SettingsPlace, { enabled = true } = {}) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.settings(org, place),
    queryFn: ({ signal }) => api.settings(org, place, signal),
    enabled,
  });
}

/** All pages that were asked for, so that what lies between an entry and now is known. */
export function useSettingsHistory(org: string, place: SettingsPlace) {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: keys.history(org, place),
    queryFn: ({ pageParam, signal }) => api.settingsHistory(org, place, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
  });
}

export function usePreviewSettings(org: string, place: SettingsPlace) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (changes: SettingChange[]) => api.previewSettings(org, place, changes),
  });
}

/** What a rollback would change now. Never from the cache: others change things too. */
export function useRollbackPreview(org: string, place: SettingsPlace, body: RollbackSettings) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...queryKeys.org(org), 'rollback-preview', place, body],
    queryFn: ({ signal }) => api.previewRollback(org, place, body, signal),
    gcTime: 0,
  });
}

function useStoreSettings(org: string, place: SettingsPlace) {
  const queryClient = useQueryClient();
  return (view: SettingsView) => {
    queryClient.setQueryData(keys.settings(org, place), view);
    // A setting can change what any page shows: harnesses, limits, connectors, quotas.
    void queryClient.invalidateQueries({ queryKey: queryKeys.org(org) });
  };
}

export function useUpdateSettings(org: string, place: SettingsPlace) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (changes: SettingChange[]) => api.updateSettings(org, place, changes),
    onSuccess: useStoreSettings(org, place),
  });
}

export function useRollbackSettings(org: string, place: SettingsPlace) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (body: RollbackSettings) => api.rollbackSettings(org, place, body),
    onSuccess: useStoreSettings(org, place),
  });
}

export function useUsage(org: string, filter: UsageFilter) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.usage(org, filter),
    queryFn: ({ signal }) => api.usage(org, filter, signal),
    // Another grouping keeps the budget on screen while it loads.
    placeholderData: (previous) => (previous?.owner === filter.owner ? previous : undefined),
  });
}

/** Read again each time it is opened: turns end in between. */
/** Asked again when a turn begins or ends, because only then something new was used. */
export function useSessionUsage(org: string, sessionId: string, isBusy: boolean) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...keys.sessionUsage(org, sessionId), isBusy],
    queryFn: ({ signal }) => api.sessionUsage(org, sessionId, signal),
    placeholderData: (previous) => previous,
    staleTime: 0,
  });
}

export interface AccountLimitsOptions {
  enabled?: boolean;
  /** Another number asks again, and keeps what is shown until the answer is there. */
  refresh?: number | undefined;
}

export function useAccountLimits(
  org: string,
  owner: 'me' | 'all',
  { enabled = true, refresh = 0 }: AccountLimitsOptions = {},
) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...keys.accountLimits(org, owner), refresh],
    queryFn: ({ signal }) => api.accountLimits(org, owner, signal),
    enabled,
    placeholderData: (previous) => previous,
  });
}

/**
 * Asks the vendor each time that something with the limits of the account opens. What it answers is then
 * in `useAccountLimits` too.
 */
export function useLiveLimits(org: string, accountId: string, { enabled = true } = {}) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: keys.liveLimits(org, accountId),
    queryFn: async () => {
      const { outcome, limits } = await api.refreshLimits(org, accountId);
      queryClient.setQueriesData<{ items: AccountLimits[] }>(
        { queryKey: queryKeys.accountLimits(org) },
        (list) =>
          list && {
            ...list,
            items: list.items.map((item) => (item.account.id === accountId ? limits : item)),
          },
      );
      return outcome;
    },
    enabled,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function useMembers(org: string, cursor: string | undefined) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...keys.members(org), cursor ?? null],
    queryFn: ({ signal }) => api.members(org, cursor, signal),
  });
}

function useForgetMembers(org: string) {
  const { me } = queryKeys;
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: keys.members(org) });
    // It may have been the person's own role.
    void queryClient.invalidateQueries({ queryKey: me });
  };
}

export function useUpdateMember(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) => api.updateMember(org, userId, role),
    onSuccess: useForgetMembers(org),
  });
}

export function useRemoveMember(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (userId: string) => api.removeMember(org, userId),
    onSuccess: useForgetMembers(org),
  });
}

/** Only for those who may manage members. */
export function useInvitations(org: string, cursor: string | undefined) {
  const { api } = useServices();
  return useQuery({
    queryKey: [...keys.invitations(org), cursor ?? null],
    queryFn: ({ signal }) => api.invitations(org, cursor, signal),
  });
}

function useForgetInvitations(org: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: keys.invitations(org) });
}

export function useCreateInvitation(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: ({ input, idempotencyKey }: { input: CreateInvitation; idempotencyKey: string }) =>
      api.createInvitation(org, input, idempotencyKey),
    onSuccess: useForgetInvitations(org),
  });
}

export function useRevokeInvitation(org: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (invitationId: string) => api.revokeInvitation(org, invitationId),
    onSuccess: useForgetInvitations(org),
  });
}
