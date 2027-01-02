import {
  type Activity,
  Attachment,
  AccessGrant,
  AccessOpened,
  AccessState,
  type AnswerApproval,
  AuditEntry,
  ConnectorDetail,
  ConnectorList,
  ConnectorOAuthStart,
  ConversationCleared,
  type CreateConnector,
  type CreateHarnessAccount,
  type CreateProject,
  type CreateProviderProfile,
  type CreateProviderProfileVersion,
  type CreateSession,
  HarnessAccountView,
  type HarnessSignInAnswer,
  HarnessSignInStart,
  HarnessSignInStep,
  type StartHarnessSignIn,
  HarnessModelsView,
  HarnessView,
  Me,
  type MoveSession,
  page,
  type OpenAccess,
  type OpenPage,
  type ChangePage,
  type AddSshKey,
  SshKey,
  SshKeyList,
  SshEnded,
  SshOpened,
  type PostActivityMessage,
  type PostMessage,
  PostMessageAccepted,
  Project,
  ProfileDeletion,
  ProviderProfileDetail,
  ProviderProfileList,
  ProviderRegionList,
  type PutConnectorOAuth,
  type PutConnectorToolRule,
  type DeleteSessions,
  SessionDeletions,
  SessionsDeleting,
  Session,
  SessionDefaults,
  SessionConnectorView,
  SessionListItem,
  type SessionListQuery,
  type UpdateConnector,
  type UpdateProviderProfile,
  type UpdateSession,
  type WakeMachine,
} from '@yoke/contracts';
import { z } from 'zod';
import { ApiError, errorFromResponse } from './api-error.ts';
import { gitApi } from './git.ts';
import { governanceCalls } from './governance.ts';
import { automationApi } from './automation.ts';
import { secretsApi } from './secrets.ts';
import { backgroundApi } from './background.ts';
import { harnessConnectorsApi } from './harness-connectors.ts';
import { machineServersApi } from './machine-servers.ts';
import { workspaceApi } from './workspace.ts';
import { pluginsApi } from './plugins.ts';
import { skillsApi } from './skills.ts';
import { readableEvents } from './stored-events.ts';

export const API_BASE = '/api/v1';
export const CSRF_HEADER = 'x-csrf-token';
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

export interface ApiClientOptions {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Called when a signed-in page finds out that the sign-in is over. Not called for `me()`. */
  onUnauthenticated: () => void;
}

export type SessionFilter = Pick<SessionListQuery, 'owner' | 'status' | 'search' | 'pinned'> & {
  cursor?: string | undefined;
  limit?: number;
};

export interface RequestOptions<T> {
  schema: z.ZodType<T>;
  body?: unknown;
  /** Sent as it is, instead of a `body`. */
  file?: Blob;
  /** For an endpoint that takes more than one kind of file. */
  fileType?: string;
  idempotencyKey?: string;
  signal?: AbortSignal | undefined;
}

export const SessionPage = page(SessionListItem);
const ProjectPage = page(Project);
const HarnessPage = page(HarnessView);
const HarnessModelsPage = page(HarnessModelsView);
const HarnessAccountPage = page(HarnessAccountView);
const SessionConnectorPage = page(SessionConnectorView);
const AuditPage = page(AuditEntry);
/** The address comes from another system, and the browser is sent there. */
const SignInStart = ConnectorOAuthStart.refine(({ authorizationUrl }) => /^https?:/i.test(authorizationUrl));
const TimelinePage = page(z.unknown()).extend({ items: z.unknown().transform(readableEvents) });
/** For commands whose effect arrives another way: on the event stream or by reading again. */
const Ignored = z.unknown();

export type SessionPage = z.infer<typeof SessionPage>;
export type AuditPage = z.infer<typeof AuditPage>;
export type ApiRequest = <T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  options: RequestOptions<T>,
) => Promise<T>;
export type ApiClient = ReturnType<typeof createApiClient>;

const segment = encodeURIComponent;
const NAME_LIMIT = Attachment.shape.name.maxLength ?? Infinity;
export const orgPath = (org: string) => `${API_BASE}/orgs/${segment(org)}`;
export const sessionPath = (org: string, sessionId: string) =>
  `${orgPath(org)}/sessions/${segment(sessionId)}`;
const profilePath = (org: string, profileId: string) =>
  `${orgPath(org)}/provider-profiles/${segment(profileId)}`;
const accountPath = (org: string, accountId: string) =>
  `${orgPath(org)}/harness-accounts/${segment(accountId)}`;
const signInPath = (org: string, signInId: string) => `${orgPath(org)}/harness-sign-ins/${segment(signInId)}`;
const connectorPath = (org: string, connectorId: string) =>
  `${orgPath(org)}/connectors/${segment(connectorId)}`;

export function withQuery(path: string, query: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) if (value !== undefined) params.set(name, value);
  return `${path}?${params.toString()}`;
}

/** A request of a signed-in person. */
export type Send = <T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  options: RequestOptions<T>,
) => Promise<T>;

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function createApiClient({ fetch, onUnauthenticated }: ApiClientOptions) {
  let csrfToken: string | null = null;

  async function request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    { schema, body, file, fileType = 'application/octet-stream', idempotencyKey, signal }: RequestOptions<T>,
  ): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    // The server looks for itself what a file is.
    if (file) headers['content-type'] = fileType;
    if (method !== 'GET' && csrfToken !== null) headers[CSRF_HEADER] = csrfToken;
    if (idempotencyKey !== undefined) headers[IDEMPOTENCY_HEADER] = idempotencyKey;

    let response: Response;
    let json: unknown;
    try {
      response = await fetch(path, {
        method,
        headers,
        credentials: 'include',
        ...(body !== undefined && { body: JSON.stringify(body) }),
        ...(file && { body: file }),
        ...(signal && { signal }),
      });
      json = await readJson(response);
    } catch (error) {
      // An aborted request was not wanted any more; TanStack Query recognises the original error.
      if (signal?.aborted) throw error;
      throw new ApiError('network', 'The server could not be reached. Check your connection.', 0);
    }
    if (!response.ok) throw errorFromResponse(response.status, json);

    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ApiError('invalid_response', 'The server sent an answer this page does not understand.', 0, {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  const authenticated: typeof request = async (...args) => {
    try {
      return await request(...args);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'unauthenticated') onUnauthenticated();
      throw error;
    }
  };

  return {
    /** `null` when nobody is signed in. Also learns the CSRF token for the other calls. */
    async me(signal?: AbortSignal): Promise<Me | null> {
      try {
        const me = await request('GET', `${API_BASE}/me`, { schema: Me, signal });
        csrfToken = me.csrfToken;
        return me;
      } catch (error) {
        if (error instanceof ApiError && error.code === 'unauthenticated') return null;
        throw error;
      }
    },
    setActiveOrganization: (organizationSlug: string) =>
      authenticated('POST', `${API_BASE}/me/active-org`, { schema: Ignored, body: { organizationSlug } }),
    signOut: () => authenticated('POST', '/auth/logout', { schema: Ignored }),

    projects: (org: string, signal?: AbortSignal) =>
      authenticated('GET', withQuery(`${orgPath(org)}/projects`, { limit: '100' }), {
        schema: ProjectPage,
        signal,
      }),
    createProject: (org: string, body: CreateProject) =>
      authenticated('POST', `${orgPath(org)}/projects`, { schema: Project, body }),

    sessions: (org: string, { limit = 25, ...query }: SessionFilter, signal?: AbortSignal) =>
      authenticated('GET', withQuery(`${orgPath(org)}/sessions`, { ...query, limit: String(limit) }), {
        schema: SessionPage,
        signal,
      }),
    setSessionPinned: (org: string, sessionId: string, pinned: boolean) =>
      authenticated(pinned ? 'PUT' : 'DELETE', `${sessionPath(org, sessionId)}/pin`, { schema: Ignored }),
    /** That the person has the session open now. */
    markSessionSeen: (org: string, sessionId: string) =>
      authenticated('PUT', `${sessionPath(org, sessionId)}/seen`, { schema: Ignored }),
    session: (org: string, sessionId: string, signal?: AbortSignal) =>
      authenticated('GET', sessionPath(org, sessionId), { schema: Session, signal }),
    /** Without a project, by what the organization says. */
    sessionDefaults: (org: string, projectId: string | undefined, signal?: AbortSignal) =>
      authenticated('GET', withQuery(`${orgPath(org)}/session-defaults`, { projectId }), {
        schema: SessionDefaults,
        signal,
      }),
    /** What happened in a session before the event with this number, or last. */
    timeline: (org: string, sessionId: string, before?: number) =>
      authenticated(
        'GET',
        withQuery(`${sessionPath(org, sessionId)}/timeline`, { before: before?.toString() }),
        {
          schema: TimelinePage,
        },
      ),
    createSession: (org: string, body: CreateSession, idempotencyKey: string) =>
      authenticated('POST', `${orgPath(org)}/sessions`, { schema: Session, body, idempotencyKey }),
    updateSession: (org: string, sessionId: string, body: UpdateSession) =>
      authenticated('PATCH', sessionPath(org, sessionId), { schema: Session, body }),
    endSession: (org: string, sessionId: string) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/end`, { schema: Session }),
    /** For good. Each is for itself, and the answer says which were refused. */
    deleteSessions: (org: string, sessionIds: string[]) =>
      authenticated('POST', `${orgPath(org)}/sessions/delete`, {
        schema: SessionsDeleting,
        body: { sessionIds } satisfies DeleteSessions,
      }),
    deleteSession: (org: string, sessionId: string) =>
      authenticated('DELETE', sessionPath(org, sessionId), { schema: SessionsDeleting }),
    /** Deletions that still wait for a machine to go. */
    sessionDeletions: (org: string, owner: 'me' | 'all', signal?: AbortSignal) =>
      authenticated('GET', withQuery(`${orgPath(org)}/session-deletions`, { owner }), {
        ...{ schema: SessionDeletions, signal },
      }),
    moveSession: (org: string, sessionId: string, body: MoveSession, idempotencyKey: string) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/move`, { schema: Session, body, idempotencyKey }),

    wakeMachine: (org: string, sessionId: string, body: WakeMachine, idempotencyKey: string) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/machine/wake`, {
        schema: Session,
        body,
        idempotencyKey,
      }),
    pauseMachine: (org: string, sessionId: string) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/machine/pause`, { schema: Session }),
    clearConversation: (org: string, sessionId: string, idempotencyKey: string) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/clear`, {
        schema: ConversationCleared,
        idempotencyKey,
      }),

    postMessage: (org: string, sessionId: string, body: PostMessage, idempotencyKey: string) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/messages`, {
        schema: PostMessageAccepted,
        body,
        idempotencyKey,
      }),
    /** The image belongs to nothing until a message is sent with it. */
    uploadImage: (org: string, file: File, projectId: string | undefined, signal?: AbortSignal) => {
      const query = { name: file.name.trim().slice(0, NAME_LIMIT) || undefined, projectId };
      return authenticated('POST', withQuery(`${orgPath(org)}/attachments`, query), {
        ...{ schema: Attachment, file, signal },
      });
    },
    deleteImage: (org: string, attachmentId: string) =>
      authenticated('DELETE', `${orgPath(org)}/attachments/${segment(attachmentId)}`, { schema: Ignored }),
    /** `keepBackground`: only the main agent stops. */
    interruptTurn: (org: string, sessionId: string, turnId: string, { keepBackground = false } = {}) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/turns/${segment(turnId)}/interrupt`, {
        schema: Ignored,
        ...(keepBackground && { body: { keepBackground } }),
      }),
    sendNow: (org: string, sessionId: string, turnId: string) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/turns/${segment(turnId)}/send-now`, {
        schema: Ignored,
      }),
    stopActivities: (org: string, sessionId: string, turnId: string) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/turns/${segment(turnId)}/activities/stop`, {
        schema: Ignored,
      }),
    messageActivity: (
      org: string,
      sessionId: string,
      { turnId, id }: Pick<Activity, 'turnId' | 'id'>,
      body: PostActivityMessage,
    ) =>
      authenticated(
        'POST',
        `${sessionPath(org, sessionId)}/turns/${segment(turnId)}/activities/${segment(id)}/messages`,
        { schema: Ignored, body },
      ),
    stopActivity: (org: string, sessionId: string, { turnId, id }: Pick<Activity, 'turnId' | 'id'>) =>
      authenticated(
        'POST',
        `${sessionPath(org, sessionId)}/turns/${segment(turnId)}/activities/${segment(id)}/stop`,
        { schema: Ignored },
      ),
    answerApproval: (org: string, sessionId: string, approvalId: string, body: AnswerApproval) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/approvals/${segment(approvalId)}`, {
        schema: Ignored,
        body,
      }),

    providerProfiles: (org: string, signal?: AbortSignal) =>
      authenticated('GET', `${orgPath(org)}/provider-profiles`, { schema: ProviderProfileList, signal }),
    providerRegions: (org: string, signal?: AbortSignal) =>
      authenticated('GET', `${orgPath(org)}/provider-regions`, { schema: ProviderRegionList, signal }),
    providerProfile: (org: string, profileId: string, signal?: AbortSignal) =>
      authenticated('GET', profilePath(org, profileId), { schema: ProviderProfileDetail, signal }),
    createProviderProfile: (org: string, body: CreateProviderProfile) =>
      authenticated('POST', `${orgPath(org)}/provider-profiles`, { schema: ProviderProfileDetail, body }),
    updateProviderProfile: (org: string, profileId: string, body: UpdateProviderProfile) =>
      authenticated('PATCH', profilePath(org, profileId), { schema: ProviderProfileDetail, body }),
    addProviderProfileVersion: (org: string, profileId: string, body: CreateProviderProfileVersion) =>
      authenticated('POST', `${profilePath(org, profileId)}/versions`, {
        schema: ProviderProfileDetail,
        body,
      }),
    /** Answers when the provider has. What it found wrong is in the version, not an error. */
    validateProviderProfile: (org: string, profileId: string, version: number) =>
      authenticated('POST', `${profilePath(org, profileId)}/validate`, {
        schema: ProviderProfileDetail,
        body: { version },
      }),
    enableProviderProfile: (org: string, profileId: string, version: number) =>
      authenticated('POST', `${profilePath(org, profileId)}/enable`, {
        schema: ProviderProfileDetail,
        body: { version },
      }),
    disableProviderProfile: (org: string, profileId: string) =>
      authenticated('POST', `${profilePath(org, profileId)}/disable`, { schema: ProviderProfileDetail }),
    /** Refused while something needs it. The message says what. */
    deleteProviderProfile: (org: string, profileId: string) =>
      authenticated('DELETE', profilePath(org, profileId), { schema: ProfileDeletion }),
    /** Ends the removal of a deleted profile without the cleanup at its provider. */
    removeProviderProfileNow: (org: string, profileId: string) =>
      authenticated('POST', `${profilePath(org, profileId)}/remove-now`, { schema: ProfileDeletion }),

    harnesses: (org: string, signal?: AbortSignal) =>
      authenticated('GET', `${orgPath(org)}/harnesses`, { schema: HarnessPage, signal }),
    /** The models that the person may choose from in a project, for every enabled harness. */
    harnessModels: (org: string, projectId: string | undefined, signal?: AbortSignal) =>
      authenticated('GET', withQuery(`${orgPath(org)}/harness-models`, { projectId }), {
        schema: HarnessModelsPage,
        signal,
      }),
    harnessAccounts: (org: string, signal?: AbortSignal) =>
      authenticated('GET', `${orgPath(org)}/harness-accounts`, { schema: HarnessAccountPage, signal }),
    createHarnessAccount: (org: string, body: CreateHarnessAccount) =>
      authenticated('POST', `${orgPath(org)}/harness-accounts`, { schema: HarnessAccountView, body }),
    rotateHarnessAccount: (org: string, accountId: string, credential: string) =>
      authenticated('POST', `${accountPath(org, accountId)}/rotate`, {
        schema: HarnessAccountView,
        body: { credential },
      }),
    removeHarnessAccount: (org: string, accountId: string) =>
      authenticated('DELETE', accountPath(org, accountId), { schema: HarnessAccountView }),
    startHarnessSignIn: (org: string, body: StartHarnessSignIn) =>
      authenticated('POST', `${orgPath(org)}/harness-sign-ins`, { schema: HarnessSignInStart, body }),
    answerHarnessSignIn: (org: string, signInId: string, body: HarnessSignInAnswer) =>
      authenticated('POST', signInPath(org, signInId), { schema: HarnessSignInStep, body }),
    cancelHarnessSignIn: (org: string, signInId: string) =>
      authenticated('DELETE', signInPath(org, signInId), { schema: Ignored }),

    connectors: (org: string, signal?: AbortSignal) =>
      authenticated('GET', `${orgPath(org)}/connectors`, { schema: ConnectorList, signal }),
    connector: (org: string, connectorId: string, signal?: AbortSignal) =>
      authenticated('GET', connectorPath(org, connectorId), { schema: ConnectorDetail, signal }),
    createConnector: (org: string, body: CreateConnector, idempotencyKey: string) =>
      authenticated('POST', `${orgPath(org)}/connectors`, { schema: ConnectorDetail, body, idempotencyKey }),
    updateConnector: (org: string, connectorId: string, body: UpdateConnector) =>
      authenticated('PATCH', connectorPath(org, connectorId), { schema: ConnectorDetail, body }),
    removeConnector: (org: string, connectorId: string) =>
      authenticated('DELETE', connectorPath(org, connectorId), { schema: Ignored }),
    putConnectorCredential: (org: string, connectorId: string, credential: string) =>
      authenticated('PUT', `${connectorPath(org, connectorId)}/credential`, {
        schema: ConnectorDetail,
        body: { credential },
      }),
    removeConnectorCredential: (org: string, connectorId: string) =>
      authenticated('DELETE', `${connectorPath(org, connectorId)}/credential`, { schema: ConnectorDetail }),
    /** Asks the connector how to sign in. Answers with where to go for it. */
    startConnectorSignIn: (org: string, connectorId: string) =>
      authenticated('POST', `${connectorPath(org, connectorId)}/oauth/start`, { schema: SignInStart }),
    putConnectorOAuth: (org: string, connectorId: string, body: PutConnectorOAuth) =>
      authenticated('PUT', `${connectorPath(org, connectorId)}/oauth`, { schema: ConnectorDetail, body }),
    /** Answers when the connector has. Why it did not is in the discovery, not an error. */
    refreshConnector: (org: string, connectorId: string) =>
      authenticated('POST', `${connectorPath(org, connectorId)}/refresh`, { schema: ConnectorDetail }),
    putConnectorToolRule: (org: string, connectorId: string, body: PutConnectorToolRule) =>
      authenticated('PUT', `${connectorPath(org, connectorId)}/tool-rules`, {
        schema: ConnectorDetail,
        body,
      }),
    sessionConnectors: (org: string, sessionId: string, signal?: AbortSignal) =>
      authenticated('GET', `${sessionPath(org, sessionId)}/connectors`, {
        schema: SessionConnectorPage,
        signal,
      }),
    putSessionConnectors: (org: string, sessionId: string, connectorIds: string[]) =>
      authenticated('PUT', `${sessionPath(org, sessionId)}/connectors`, {
        schema: SessionConnectorPage,
        body: { connectorIds },
      }),

    /** What of the session's machine the caller can reach. */
    access: (org: string, sessionId: string, signal?: AbortSignal) =>
      authenticated('GET', `${sessionPath(org, sessionId)}/access`, { schema: AccessState, signal }),
    openAccess: (org: string, sessionId: string, body: OpenAccess) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/access`, { schema: AccessOpened, body }),
    accessGrant: (org: string, sessionId: string, grantId: string) =>
      authenticated('GET', `${sessionPath(org, sessionId)}/access/${segment(grantId)}`, {
        schema: AccessGrant,
      }),
    endAccess: (org: string, sessionId: string, grantId: string) =>
      authenticated('DELETE', `${sessionPath(org, sessionId)}/access/${segment(grantId)}`, {
        schema: AccessGrant,
      }),
    /** Opens a port of the machine as a page of its own. */
    openPage: (org: string, sessionId: string, body: OpenPage) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/pages`, { schema: AccessGrant, body }),
    changePage: (org: string, sessionId: string, grantId: string, body: ChangePage) =>
      authenticated('PATCH', `${sessionPath(org, sessionId)}/pages/${segment(grantId)}`, {
        schema: AccessGrant,
        body,
      }),
    /** A way in for the SSH programs of the person. */
    openSsh: (org: string, sessionId: string) =>
      authenticated('POST', `${sessionPath(org, sessionId)}/ssh`, { schema: SshOpened }),
    /** Ends all SSH access to the session that the person may end. */
    endSsh: (org: string, sessionId: string) =>
      authenticated('DELETE', `${sessionPath(org, sessionId)}/ssh`, { schema: SshEnded }),
    sshKeys: (signal?: AbortSignal) =>
      authenticated('GET', '/api/v1/me/ssh-keys', { schema: SshKeyList, signal }),
    addSshKey: (body: AddSshKey) => authenticated('POST', '/api/v1/me/ssh-keys', { schema: SshKey, body }),
    removeSshKey: (id: string) =>
      authenticated('DELETE', `/api/v1/me/ssh-keys/${segment(id)}`, { schema: Ignored }),

    audit: (org: string, cursor: string | undefined, signal?: AbortSignal) =>
      authenticated('GET', withQuery(`${orgPath(org)}/audit`, { cursor, limit: '50' }), {
        schema: AuditPage,
        signal,
      }),

    ...governanceCalls(authenticated),
    ...automationApi(authenticated),
    ...secretsApi(authenticated),
    ...skillsApi(authenticated),
    ...pluginsApi(authenticated),
    ...gitApi(authenticated),
    ...workspaceApi(authenticated),
    ...backgroundApi(authenticated),
    ...harnessConnectorsApi(authenticated),
    ...machineServersApi(authenticated),
  };
}
