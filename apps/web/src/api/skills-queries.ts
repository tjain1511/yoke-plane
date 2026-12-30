import type { CreateSkill, PutSkillContent, SkillGitSource, SkillView, UpdateSkill } from '@yoke/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServices } from '../services.tsx';
import { queryKeys } from './queries.ts';
import type { SkillUpload } from './skills.ts';

/** Below the organization like all others, so that they are forgotten with it. */
const keys = {
  all: (org: string) => ['org', org, 'skills'] as const,
  list: (org: string) => ['org', org, 'skills', 'list'] as const,
  templates: (org: string) => ['org', org, 'skills', 'templates'] as const,
  one: (org: string, id: string) => ['org', org, 'skills', 'one', id] as const,
  versions: (org: string, id: string) => ['org', org, 'skills', 'one', id, 'versions'] as const,
  ofSession: (org: string, sessionId: string) => [...queryKeys.session(org, sessionId), 'skills'] as const,
};

/** All that the person can see: shared, of projects, and their own. */
export function useSkills(org: string, { enabled = true }: { enabled?: boolean } = {}) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.list(org),
    queryFn: ({ signal }) => api.skills(org, signal),
    enabled,
  });
}

export function useSkillTemplates(org: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.templates(org),
    queryFn: ({ signal }) => api.skillTemplates(org, signal),
  });
}

export function useSkill(org: string, skillId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.one(org, skillId),
    queryFn: ({ signal }) => api.skill(org, skillId, signal),
  });
}

export function useSkillVersions(org: string, skillId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.versions(org, skillId),
    queryFn: ({ signal }) => api.skillVersions(org, skillId, signal),
  });
}

/** The list says what changed; the page of the skill is read again with its new content. */
function useRefreshSkills(org: string) {
  const queryClient = useQueryClient();
  return ({ id }: SkillView) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.list(org) }),
      queryClient.invalidateQueries({ queryKey: keys.one(org, id) }),
    ]);
}

export function useCreateSkill(org: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ input, idempotencyKey }: { input: CreateSkill; idempotencyKey: string }) =>
      api.createSkill(org, input, idempotencyKey),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.list(org) }),
  });
}

export function useUpdateSkill(org: string, skillId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (change: UpdateSkill) => api.updateSkill(org, skillId, change),
    onSuccess: useRefreshSkills(org),
  });
}

export function usePutSkillContent(org: string, skillId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: (input: PutSkillContent) => api.putSkillContent(org, skillId, input),
    onSuccess: useRefreshSkills(org),
  });
}

/** Makes an old version the newest one again. */
export function useRestoreSkillVersion(org: string, skillId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: async ({ version, basedOn }: { version: number; basedOn: number }) =>
      api.putSkillContent(org, skillId, { basedOn, content: await api.skillVersion(org, skillId, version) }),
    onSuccess: useRefreshSkills(org),
  });
}

export function useRefreshSkill(org: string, skillId: string) {
  const { api } = useServices();
  return useMutation({
    mutationFn: () => api.refreshSkill(org, skillId),
    onSuccess: useRefreshSkills(org),
  });
}

export function useRemoveSkill(org: string, skillId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.removeSkill(org, skillId),
    // Not the skill itself: its page is still open, and it would answer "not found".
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.list(org) }),
  });
}

export function useLookForSkills(org: string) {
  const { api } = useServices();
  return useMutation({ mutationFn: (source: SkillGitSource) => api.lookForSkills(org, source) });
}

export function useReadSkills(org: string) {
  const { api } = useServices();
  return useMutation({ mutationFn: (upload: SkillUpload) => api.readSkills(org, upload) });
}

/** What the agent of a session knows. Everyone who can read the session can read this. */
export function useSessionSkills(org: string, sessionId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: keys.ofSession(org, sessionId),
    queryFn: ({ signal }) => api.sessionSkills(org, sessionId, signal),
  });
}

export function usePutSessionSkills(org: string, sessionId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (skillIds: string[]) => api.putSessionSkills(org, sessionId, skillIds),
    onSuccess: (skills) => {
      queryClient.setQueryData(keys.ofSession(org, sessionId), skills);
    },
  });
}
