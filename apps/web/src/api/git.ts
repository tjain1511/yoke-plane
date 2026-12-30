import {
  type ConnectGitToken,
  GitAccountCheck,
  GitAccountView,
  GitAppView,
  GitBranch,
  GitConnectStart,
  type GitHostKind,
  GitHostView,
  GitRepositoryList,
  page,
  type PullRequestText,
  type PutGitApp,
  type RepositoryAction,
  RepositoryOperation,
  type ResolveGitAddress,
  ResolvedGitAddress,
  SessionRepositoryView,
  type RemoveRepositoryQuery,
  RepositoryRemoval,
  SessionRepository,
  type SessionRepositoryInput,
} from '@yoke/contracts';
import { z } from 'zod';
import type { Send } from './client.ts';

const HostPage = page(GitHostView);
const AccountPage = page(GitAccountView);
const BranchPage = page(GitBranch);
/** The browser is sent there. */
const ConnectStart = GitConnectStart.refine(({ authorizationUrl }) => /^https?:/i.test(authorizationUrl));
const Ignored = z.unknown();

export interface GitSearch {
  query: string;
  cursor?: string | undefined;
}

/** One of the repositories of a session. Without its ID: the first. */
export interface RepositoryPlace {
  sessionId: string;
  repositoryId?: string | undefined;
}

/** Git accounts and what they reach. Part of the client in `client.ts`. */
export function gitApi(send: Send) {
  const id = encodeURIComponent;
  const git = (org: string) => `/api/v1/orgs/${id(org)}/git`;
  const account = (org: string, accountId: string) => `${git(org)}/accounts/${id(accountId)}`;
  const repositories = (org: string, sessionId: string) =>
    `/api/v1/orgs/${id(org)}/sessions/${id(sessionId)}/repositories`;
  const work = (org: string, { sessionId, repositoryId }: RepositoryPlace, path = '') =>
    `/api/v1/orgs/${id(org)}/sessions/${id(sessionId)}/repository${path}` +
    (repositoryId === undefined ? '' : `?repositoryId=${id(repositoryId)}`);
  const search = ({ query, cursor }: GitSearch, more: Record<string, string> = {}) =>
    new URLSearchParams({
      ...more,
      ...(query !== '' && { query }),
      ...(cursor !== undefined && { cursor }),
    }).toString();

  return {
    gitHosts: (org: string, signal?: AbortSignal) =>
      send('GET', `${git(org)}/hosts`, { schema: HostPage, signal }),
    gitApp: (org: string, host: GitHostKind, signal?: AbortSignal) =>
      send('GET', `${git(org)}/apps/${host}`, { schema: GitAppView, signal }),
    putGitApp: (org: string, host: GitHostKind, body: PutGitApp) =>
      send('PUT', `${git(org)}/apps/${host}`, { schema: GitAppView, body }),
    removeGitApp: (org: string, host: GitHostKind) =>
      send('DELETE', `${git(org)}/apps/${host}`, { schema: Ignored }),

    gitAccounts: (org: string, owner: 'me' | 'all', signal?: AbortSignal) =>
      send('GET', `${git(org)}/accounts?owner=${owner}`, { schema: AccountPage, signal }),
    connectGitToken: (org: string, body: ConnectGitToken) =>
      send('POST', `${git(org)}/accounts`, { schema: GitAccountView, body }),
    /** Answers with where to go to connect. */
    startGitConnect: (org: string, host: GitHostKind) =>
      send('POST', `${git(org)}/accounts/oauth/start`, { schema: ConnectStart, body: { host } }),
    removeGitAccount: (org: string, accountId: string) =>
      send('DELETE', account(org, accountId), { schema: Ignored }),

    checkGitAccount: (org: string, accountId: string) =>
      send('POST', `${account(org, accountId)}/check`, { schema: GitAccountCheck, body: {} }),
    resolveGitAddress: (org: string, body: ResolveGitAddress, signal?: AbortSignal) =>
      send('POST', `${git(org)}/resolve`, { schema: ResolvedGitAddress, body, signal }),

    gitRepositories: (org: string, accountId: string, find: GitSearch, signal?: AbortSignal) =>
      send('GET', `${account(org, accountId)}/repositories?${search(find)}`, {
        schema: GitRepositoryList,
        signal,
      }),
    gitBranches: (
      org: string,
      accountId: string,
      repository: string,
      find: GitSearch,
      signal?: AbortSignal,
    ) =>
      send('GET', `${account(org, accountId)}/branches?${search(find, { repository })}`, {
        schema: BranchPage,
        signal,
      }),

    /** Gives a session another repository. */
    addRepository: (org: string, sessionId: string, body: SessionRepositoryInput, idempotencyKey: string) =>
      send('POST', repositories(org, sessionId), { schema: SessionRepository, body, idempotencyKey }),
    removeRepository: (
      org: string,
      sessionId: string,
      { repositoryId, files }: RemoveRepositoryQuery & { repositoryId: string },
    ) =>
      send('DELETE', `${repositories(org, sessionId)}/${id(repositoryId)}?files=${files}`, {
        schema: RepositoryRemoval,
      }),

    /** The changes of a session in its repository, and its pull request. */
    sessionRepository: (org: string, place: RepositoryPlace, signal?: AbortSignal) =>
      send('GET', work(org, place), { schema: SessionRepositoryView, signal }),
    /** The machine does it. `repositoryOperation` says what came of it. */
    askRepository: (org: string, place: RepositoryPlace, body: RepositoryAction, idempotencyKey: string) =>
      send('POST', work(org, place, '/operations'), {
        schema: RepositoryOperation,
        body,
        idempotencyKey,
      }),
    repositoryOperation: (org: string, sessionId: string, operationId: string, signal?: AbortSignal) =>
      send('GET', work(org, { sessionId }, `/operations/${id(operationId)}`), {
        schema: RepositoryOperation,
        signal,
      }),
    openPullRequest: (org: string, place: RepositoryPlace, body: PullRequestText) =>
      send('POST', work(org, place, '/pull-request'), { schema: SessionRepositoryView, body }),
    refreshPullRequest: (org: string, place: RepositoryPlace) =>
      send('POST', work(org, place, '/pull-request/refresh'), { schema: SessionRepositoryView }),
  };
}
