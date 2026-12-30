import {
  type CreateSkill,
  FoundSkills,
  page,
  type PutSkillContent,
  type ReadSkillFolder,
  SessionSkillView,
  SkillContent,
  SkillDetail,
  type SkillGitSource,
  SkillTemplate,
  SkillVersionView,
  SkillView,
  type UpdateSkill,
} from '@yoke/contracts';
import { z } from 'zod';
import type { Send } from './client.ts';

const Ignored = z.unknown();
const SkillPage = page(SkillView);
const TemplatePage = page(SkillTemplate);
const VersionPage = page(SkillVersionView);
const SessionSkillPage = page(SessionSkillView);

/** A zip file, or the files of a folder. */
export type SkillUpload = Blob | ReadSkillFolder;

/** Skills and which of them a session has. Part of the client in `client.ts`. */
export function skillsApi(send: Send) {
  const id = encodeURIComponent;
  const orgPath = (org: string) => `/api/v1/orgs/${id(org)}`;
  const skills = (org: string) => `${orgPath(org)}/skills`;
  const skill = (org: string, skillId: string) => `${skills(org)}/${id(skillId)}`;
  const ofSession = (org: string, sessionId: string) => `${orgPath(org)}/sessions/${id(sessionId)}/skills`;

  return {
    skills: (org: string, signal?: AbortSignal) => send('GET', skills(org), { schema: SkillPage, signal }),
    skillTemplates: (org: string, signal?: AbortSignal) =>
      send('GET', `${skills(org)}/templates`, { schema: TemplatePage, signal }),
    skill: (org: string, skillId: string, signal?: AbortSignal) =>
      send('GET', skill(org, skillId), { schema: SkillDetail, signal }),
    createSkill: (org: string, body: CreateSkill, idempotencyKey: string) =>
      send('POST', skills(org), { schema: SkillView, body, idempotencyKey }),
    updateSkill: (org: string, skillId: string, body: UpdateSkill) =>
      send('PATCH', skill(org, skillId), { schema: SkillView, body }),
    putSkillContent: (org: string, skillId: string, body: PutSkillContent) =>
      send('PUT', `${skill(org, skillId)}/content`, { schema: SkillView, body }),
    /** Reads its repository again. */
    refreshSkill: (org: string, skillId: string) =>
      send('POST', `${skill(org, skillId)}/refresh`, { schema: SkillView }),
    removeSkill: (org: string, skillId: string) => send('DELETE', skill(org, skillId), { schema: Ignored }),
    skillVersions: (org: string, skillId: string, signal?: AbortSignal) =>
      send('GET', `${skill(org, skillId)}/versions`, { schema: VersionPage, signal }),
    skillVersion: (org: string, skillId: string, version: number, signal?: AbortSignal) =>
      send('GET', `${skill(org, skillId)}/versions/${String(version)}`, { schema: SkillContent, signal }),

    /** What is in a repository. Stores nothing. */
    lookForSkills: (org: string, body: SkillGitSource) =>
      send('POST', `${skills(org)}/look`, { schema: FoundSkills, body }),
    /** What is in an upload. Stores nothing. */
    readSkills: (org: string, upload: SkillUpload) =>
      send('POST', `${skills(org)}/read`, {
        schema: FoundSkills,
        ...(upload instanceof Blob ? { file: upload, fileType: 'application/zip' } : { body: upload }),
      }),

    sessionSkills: (org: string, sessionId: string, signal?: AbortSignal) =>
      send('GET', ofSession(org, sessionId), { schema: SessionSkillPage, signal }),
    putSessionSkills: (org: string, sessionId: string, skillIds: string[]) =>
      send('PUT', ofSession(org, sessionId), { schema: SessionSkillPage, body: { skillIds } }),
  };
}
