import type { PreviewTarget, WorkspaceAnswerOf, WorkspaceQuery, WorkspaceQueryInput } from '@yoke/contracts';
import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useServices } from '../services.tsx';
import { errorFromResponse } from './api-error.ts';
import type { ApiClient } from './client.ts';

export const workspaceKey = (org: string, sessionId: string) => ['org', org, 'workspace', sessionId] as const;
const asked = (org: string, sessionId: string) => [...workspaceKey(org, sessionId), 'ask'] as const;

/** Files change when the agent works and not when somebody looks away, so they are not asked for again then. */
const ON_THE_MACHINE = { staleTime: 60_000, refetchOnWindowFocus: false } as const;
/** What a commit has never changes. */
const isFixed = (query: WorkspaceQueryInput) =>
  query.kind === 'commit' ||
  (query.kind === 'file' && query.commit != null) ||
  (query.kind === 'diff' && query.range.kind === 'commit');

export const workspaceQuery = <Kind extends WorkspaceQuery['kind']>(
  api: ApiClient,
  org: string,
  sessionId: string,
  query: WorkspaceQueryInput & { kind: Kind },
) =>
  queryOptions<WorkspaceAnswerOf<Kind>>({
    queryKey: [...asked(org, sessionId), query],
    queryFn: ({ signal }) => api.askWorkspace<Kind>(org, sessionId, query, signal),
    ...ON_THE_MACHINE,
  });

/** Asks the machine. Give null while there is nothing to ask. */
export function useWorkspace<Kind extends WorkspaceQuery['kind']>(
  org: string,
  sessionId: string,
  query: (WorkspaceQueryInput & { kind: Kind }) | null,
  { keep = false }: { keep?: boolean } = {},
) {
  const { api } = useServices();
  return useQuery<WorkspaceAnswerOf<Kind>>({
    queryKey: [...asked(org, sessionId), query],
    queryFn: ({ signal }) => {
      if (!query) throw new Error('nothing was asked');
      return api.askWorkspace<Kind>(org, sessionId, query, signal);
    },
    enabled: query !== null,
    ...ON_THE_MACHINE,
    ...(query && isFixed(query) && { staleTime: Infinity }),
    ...(keep && { placeholderData: keepPreviousData }),
  });
}

export function useDirectory(
  org: string,
  sessionId: string,
  { path, ignored }: { path: string; ignored: boolean },
  { enabled }: { enabled: boolean },
) {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: [...asked(org, sessionId), 'list', path, ignored],
    queryFn: ({ pageParam, signal }) =>
      api.askWorkspace(org, sessionId, { kind: 'list', path, ignored, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: ({ nextOffset }) => nextOffset,
    enabled,
    ...ON_THE_MACHINE,
  });
}

export interface LogOf {
  repository: string;
  revision: string | null;
  path: string | null;
}
export function useLog(org: string, sessionId: string, of: LogOf | null) {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: [...asked(org, sessionId), 'log', of],
    queryFn: ({ pageParam, signal }) => {
      if (!of) throw new Error('nothing was asked');
      return api.askWorkspace(org, sessionId, { kind: 'log', ...of, offset: pageParam }, signal);
    },
    initialPageParam: 0,
    getNextPageParam: ({ nextOffset }) => nextOffset,
    enabled: of !== null,
    ...ON_THE_MACHINE,
  });
}

export const outputsQuery = (api: ApiClient, org: string, sessionId: string) =>
  queryOptions({
    queryKey: [...workspaceKey(org, sessionId), 'outputs'],
    queryFn: ({ signal }) => api.outputs(org, sessionId, signal),
  });

export function useOutputs(org: string, sessionId: string) {
  const { api } = useServices();
  return useQuery(outputsQuery(api, org, sessionId));
}

export function useDeleteArtifact(org: string, sessionId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (artifactId: string) => api.deleteArtifact(org, sessionId, artifactId),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: [...workspaceKey(org, sessionId), 'outputs'] }),
  });
}

/** Reads everything again that is on the screen. */
export function useRefreshWorkspace(org: string, sessionId: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: workspaceKey(org, sessionId) });
}

/** Reads again when `version` changes: a turn ended, the repository or the machine changed. */
export function useFreshWorkspace(org: string, sessionId: string, version: string) {
  const queryClient = useQueryClient();
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    void queryClient.invalidateQueries({ queryKey: workspaceKey(org, sessionId) });
  }, [queryClient, org, sessionId, version]);
}

/**
 * The address of a page apart from the product. One of the machine is asked for again when the files may
 * have changed, which loads the page anew. A kept one stays until its content is another.
 */
export function usePreview(
  org: string,
  sessionId: string,
  of: { target: PreviewTarget; version: string | null } | null,
) {
  const { api } = useServices();
  const key = of?.target.kind === 'artifact' ? ['org', org, 'preview', sessionId] : asked(org, sessionId);
  return useQuery({
    queryKey: [...key, 'preview', of],
    queryFn: ({ signal }) => {
      if (!of) throw new Error('nothing was asked');
      return api.preview(org, sessionId, of.target, signal);
    },
    enabled: of !== null,
    // The address ends soon, so nobody finds an old one.
    ...{ gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false },
  });
}

/** The bytes of a file for a viewer of the browser. */
export function useBlob(url: string) {
  return useQuery({
    queryKey: ['blob', url],
    queryFn: async ({ signal }) => {
      const response = await fetch(url, { signal, credentials: 'same-origin' });
      if (!response.ok) throw errorFromResponse(response.status, await response.json().catch(() => null));
      return response.blob();
    },
    gcTime: 0,
    ...ON_THE_MACHINE,
  });
}

/** The text of an artifact. Give null for what is not text, or is too long for a page. */
export function useText(url: string | null) {
  return useQuery({
    queryKey: ['text', url],
    queryFn: async ({ signal }) => {
      if (url === null) throw new Error('nothing was asked');
      const response = await fetch(url, { signal, credentials: 'same-origin' });
      if (!response.ok) throw errorFromResponse(response.status, await response.json().catch(() => null));
      return response.text();
    },
    enabled: url !== null,
    gcTime: 0,
    ...ON_THE_MACHINE,
  });
}

/** A file in pieces, so that the page never holds more of it than somebody asked for. */
export const fileQuery = (
  api: ApiClient,
  org: string,
  sessionId: string,
  { path, commit }: { path: string; commit: string | null },
  viewBytes: number,
) =>
  infiniteQueryOptions({
    queryKey: [...asked(org, sessionId), 'file', path, commit],
    queryFn: ({ pageParam, signal }) =>
      api.askWorkspace(org, sessionId, { kind: 'file', path, commit, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: ({ fileKind, bytes, offset, data }) => {
      const next = offset + bytesOf(data).length;
      const isText = fileKind === 'text' || fileKind === 'markdown';
      return isText && next > offset && next < Math.min(bytes, viewBytes) ? next : null;
    },
    ...ON_THE_MACHINE,
    ...(commit !== null && { staleTime: Infinity }),
  });

export function useFile(
  org: string,
  sessionId: string,
  of: { path: string; commit: string | null },
  viewBytes: number,
) {
  const { api } = useServices();
  return useInfiniteQuery(fileQuery(api, org, sessionId, of, viewBytes));
}

export const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (one) => one.charCodeAt(0));
