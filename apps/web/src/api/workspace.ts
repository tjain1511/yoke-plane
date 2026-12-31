import {
  Preview,
  type PreviewTarget,
  SessionOutputs,
  WorkspaceAnswer,
  type WorkspaceAnswerOf,
  type WorkspaceQuery,
  type WorkspaceQueryInput,
} from '@yoke/contracts';
import { z } from 'zod';
import type { Send } from './client.ts';

const Ignored = z.unknown();
const id = encodeURIComponent;
const session = (org: string, sessionId: string) => `/api/v1/orgs/${id(org)}/sessions/${id(sessionId)}`;

/** Files, history and outputs of a session. Part of the client in `client.ts`. */
export function workspaceApi(send: Send) {
  return {
    /** The machine answers, so this takes as long as the machine does. */
    askWorkspace: async <Kind extends WorkspaceQuery['kind']>(
      org: string,
      sessionId: string,
      query: WorkspaceQueryInput & { kind: Kind },
      signal?: AbortSignal,
    ): Promise<WorkspaceAnswerOf<Kind>> => {
      const { kind } = query;
      const ofKind = (answer: WorkspaceAnswer): answer is WorkspaceAnswerOf<Kind> => answer.kind === kind;
      const path = `${session(org, sessionId)}/workspace/query`;
      return send('POST', path, { schema: WorkspaceAnswer.refine(ofKind), body: query, signal });
    },
    preview: (org: string, sessionId: string, target: PreviewTarget, signal?: AbortSignal) =>
      send('POST', `${session(org, sessionId)}/previews`, { schema: Preview, body: target, signal }),
    outputs: (org: string, sessionId: string, signal?: AbortSignal) =>
      send('GET', `${session(org, sessionId)}/outputs`, { schema: SessionOutputs, signal }),
    deleteArtifact: (org: string, sessionId: string, artifactId: string) =>
      send('DELETE', `${session(org, sessionId)}/artifacts/${id(artifactId)}`, { schema: Ignored }),
  };
}

/** Where the browser gets the bytes from. */
export const workspaceUrls = {
  file: (
    org: string,
    sessionId: string,
    { path, commit, download }: { path: string; commit?: string | undefined; download: boolean },
  ) => {
    const query = new URLSearchParams({
      path,
      ...(commit && { commit }),
      ...(download && { download: '1' }),
    });
    return `${session(org, sessionId)}/workspace/file?${query.toString()}`;
  },
  /** `version` changes with the content, so that a new one is not mistaken for the old. */
  artifact: (
    org: string,
    sessionId: string,
    { id: artifactId, sha256 }: { id: string; sha256: string },
    { download }: { download: boolean },
  ) =>
    `${session(org, sessionId)}/artifacts/${id(artifactId)}?${download ? 'download=1&' : ''}v=${sha256.slice(0, 12)}`,
  /** Leads to a page apart from the product, for a tab of its own. */
  preview: (org: string, sessionId: string, target: PreviewTarget) => {
    const query = new URLSearchParams(
      target.kind === 'artifact'
        ? { artifactId: target.artifactId }
        : { path: target.path, ...(target.commit !== null && { commit: target.commit }) },
    );
    return `${session(org, sessionId)}/previews/open?${query.toString()}`;
  },
};
export type WorkspaceUrls = typeof workspaceUrls;
