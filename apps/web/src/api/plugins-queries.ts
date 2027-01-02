import type {
  CreatePlugin,
  PluginUpload,
  PluginView,
  RefreshPlugin,
  SkillGitSource,
  UpdatePlugin,
} from '@yoke/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServices } from '../services.tsx';
import { queryKeys } from './queries.ts';

/** Below the organization like all others, so that they are forgotten with it. */
const keys = {
  list: (org: string) => ['org', org, 'plugins', 'list'] as const,
  one: (org: string, id: string) => ['org', org, 'plugins', 'one', id] as const,
  versions: (org: string, id: string) => ['org', org, 'plugins', 'one', id, 'versions'] as const,
  file: (org: string, id: string, version: number, path: string) =>
    ['org', org, 'plugins', 'one', id, 'file', version, path] as const,
  ofSession: (org: string, sessionId: string) => [...queryKeys.session(org, sessionId), 'plugins'] as const,
};

/** All that the person can see: shared, of projects, and their own. */
export function usePlugins(org: string, { enabled = true }: { enabled?: boolean } = {}) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.list(org),
    queryFn: ({ signal }) => api.plugins(org, signal),
    enabled,
  });
}

export function usePlugin(org: string, pluginId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.one(org, pluginId),
    queryFn: ({ signal }) => api.plugin(org, pluginId, signal),
  });
}

export function usePluginVersions(org: string, pluginId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.versions(org, pluginId),
    queryFn: ({ signal }) => api.pluginVersions(org, pluginId, signal),
  });
}

export function usePluginFile(org: string, { id, version }: PluginView, path: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.file(org, id, version, path),
    queryFn: ({ signal }) => api.pluginFile(org, id, path, signal),
    // A version never changes.
    staleTime: Infinity,
  });
}

function useRefreshPlugins(org: string) {
  const queryClient = useQueryClient();
  return ({ id }: PluginView) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.list(org) }),
      queryClient.invalidateQueries({ queryKey: keys.one(org, id) }),
      // An update can bring connectors, and take some along.
      queryClient.invalidateQueries({ queryKey: queryKeys.connectors(org) }),
    ]);
}

export function useCreatePlugin(org: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ input, idempotencyKey }: { input: CreatePlugin; idempotencyKey: string }) =>
      api.createPlugin(org, input, idempotencyKey),
    // It can bring connectors.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.list(org) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.connectors(org) }),
      ]),
  });
}

export function useUpdatePlugin(org: string, pluginId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (change: UpdatePlugin) => api.updatePlugin(org, pluginId, change),
    onSuccess: useRefreshPlugins(org),
  });
}

/** Reads its repository again, to say what is different. */
export function useLookAtPlugin(org: string, pluginId: string) {
  const { api } = useServices();
  return useMutation({ mutationFn: () => api.lookAtPlugin(org, pluginId) });
}

export function useRefreshPlugin(org: string, pluginId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (body: RefreshPlugin) => api.refreshPlugin(org, pluginId, body),
    onSuccess: useRefreshPlugins(org),
  });
}

export function useRemovePlugin(org: string, pluginId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.removePlugin(org, pluginId),
    // Not the plugin itself: its page is still open, and it would answer "not found".
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.list(org) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.connectors(org) }),
      ]),
  });
}

export function useLookForPlugins(org: string) {
  const { api } = useServices();
  return useMutation({ mutationFn: (source: SkillGitSource) => api.lookForPlugins(org, source) });
}

export function useReadPlugins(org: string) {
  const { api } = useServices();
  return useMutation({ mutationFn: (upload: PluginUpload) => api.readPlugins(org, upload) });
}

/** Everyone who can read the session can read this. */
export function useSessionPlugins(org: string, sessionId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.ofSession(org, sessionId),
    queryFn: ({ signal }) => api.sessionPlugins(org, sessionId, signal),
  });
}

export function usePutSessionPlugins(org: string, sessionId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (pluginIds: string[]) => api.putSessionPlugins(org, sessionId, pluginIds),
    onSuccess: (plugins) => {
      queryClient.setQueryData(keys.ofSession(org, sessionId), plugins);
      // Its connectors come and go with it.
      void queryClient.invalidateQueries({ queryKey: queryKeys.sessionConnectors(org, sessionId) });
    },
  });
}
