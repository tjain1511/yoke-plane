import type { GitRepository } from '@yoke/contracts';
import { z } from 'zod';
import { parseRepositoryAddress } from './address.ts';
import { GitHostError } from './errors.ts';
import type { GitHost, HostPullRequest } from './host.ts';
import {
  bearer,
  createRest,
  ifVisible,
  noSuchFolder,
  pullRequestNotAllowed,
  pullRequestRefused,
  readChosen,
} from './rest.ts';

export const GITLAB_URL = 'https://gitlab.com';

export interface GitLabOptions {
  /** Where people sign in and git clones from. The API is at `<webUrl>/api/v4`. */
  webUrl?: string;
  /** The API, when this process reaches it elsewhere. */
  apiUrl?: string;
  /** For everything that one call does. */
  deadlineMs?: number;
}

const PAGE = 100;
/** Whoever reaches more searches by the whole name. */
const MAX_PAGES = 20;

const User = z.object({ id: z.number(), username: z.string(), name: z.string().nullish() });
const TokenInfo = z.object({
  expires_at: z.string().nullish(),
  scopes: z.array(z.string()).nullish(),
});
const Project = z.object({
  path_with_namespace: z.string(),
  visibility: z.string().nullish(),
  /** Null in an empty project. */
  default_branch: z.string().nullish(),
  description: z.string().nullish(),
  last_activity_at: z.string().nullish(),
  archived: z.boolean().nullish(),
  forked_from_project: z.unknown().optional(),
  permissions: z
    .object({
      project_access: z.object({ access_level: z.number() }).nullish(),
      group_access: z.object({ access_level: z.number() }).nullish(),
    })
    .nullish(),
});
/** What GitLab calls a developer, who may push. */
const DEVELOPER = 30;
/** With `api` a token may do everything that sessions need. */
const API_SCOPE = 'api';
const missingIn = (info: z.infer<typeof TokenInfo> | undefined): string[] =>
  info?.scopes && !info.scopes.includes(API_SCOPE) ? [`${API_SCOPE} (scope)`] : [];
const Branch = z.object({ name: z.string(), commit: z.object({ id: z.string() }) });
const Commit = z.object({ id: z.string() });
const TreeEntry = z.object({ id: z.string(), type: z.string(), path: z.string(), mode: z.string() });
const Blob = z.object({ content: z.string(), encoding: z.literal('base64') });
const MergeRequest = z.object({
  iid: z.number().int().positive(),
  web_url: z.url({ protocol: /^https?$/ }),
  title: z.string(),
  state: z.string(),
  draft: z.boolean().nullish(),
  source_branch: z.string(),
  target_branch: z.string(),
  head_pipeline: z.object({ status: z.string() }).nullish(),
});

/** Every other word of GitLab is about a pipeline that has not ended. */
const PIPELINES = new Map<string, HostPullRequest['checks']>([
  ['success', 'passing'],
  ['failed', 'failing'],
  ['canceled', 'failing'],
  ['skipped', null],
]);
function checksOf(status: string | undefined): HostPullRequest['checks'] {
  if (status === undefined) return null;
  return PIPELINES.has(status) ? (PIPELINES.get(status) ?? null) : 'pending';
}

const toPullRequest = (found: z.infer<typeof MergeRequest>): HostPullRequest => ({
  number: found.iid,
  url: found.web_url,
  title: found.title,
  state: found.state === 'merged' ? 'merged' : found.state === 'closed' ? 'closed' : 'open',
  draft: found.draft ?? false,
  checks: checksOf(found.head_pipeline?.status),
  head: found.source_branch,
  base: found.target_branch,
});
const toRepository = (found: z.infer<typeof Project>): GitRepository => {
  const at = new Date(found.last_activity_at ?? Number.NaN);
  return {
    fullName: found.path_with_namespace,
    private: found.visibility !== 'public',
    defaultBranch: found.default_branch ?? 'main',
    description: found.description ?? null,
    pushedAt: Number.isNaN(at.getTime()) ? null : at.toISOString(),
    archived: found.archived ?? false,
    fork: Boolean(found.forked_from_project),
    canPush: found.permissions
      ? Math.max(
          found.permissions.project_access?.access_level ?? 0,
          found.permissions.group_access?.access_level ?? 0,
        ) >= DEVELOPER
      : null,
  };
};

/**
 * GitLab.com, or a self-managed GitLab. People connect with a personal access token. A merge request is
 * what the platform calls a pull request.
 */
export function createGitLab({
  webUrl: givenWebUrl = GITLAB_URL,
  apiUrl: givenApiUrl,
  deadlineMs = 20_000,
}: GitLabOptions = {}): GitHost {
  const webUrl = givenWebUrl.replace(/\/+$/, '');
  const apiUrl = (givenApiUrl ?? `${webUrl}/api/v4`).replace(/\/+$/, '');
  const { protocol, host, hostname } = new URL(webUrl);
  const isPublic = webUrl === GITLAB_URL;
  const name = isPublic ? 'GitLab' : `GitLab (${host})`;
  const { request, read, guarded, gitAccess, download } = createRest({
    name,
    webUrl,
    apiUrl,
    // Another address than GitLab's own comes from whoever runs the installation, never from a tenant.
    allowPrivate: !isPublic || givenApiUrl !== undefined,
    deadlineMs,
    headers: { accept: 'application/json' },
  });
  const projectPath = (fullName: string) => `/projects/${encodeURIComponent(fullName)}`;
  const noApp = () => new GitHostError('app_required', `${name} accounts are connected with a token`);

  const isRepositoryName = (fullName: string) => {
    const parts = fullName.split('/');
    return (
      parts.length >= 2 &&
      parts.every((part) => /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,254}$/.test(part) && !/^\.{1,2}$/.test(part)) &&
      !/\.(?:git|atom)$/i.test(fullName)
    );
  };

  return {
    kind: 'gitlab',
    name,
    webUrl,
    takesApp: false,
    pullRequestName: 'merge request',
    newTokenUrl: `${webUrl}/-/user_settings/personal_access_tokens`,
    installUrl: () => webUrl,

    isRepositoryName,
    parseAddress: (text) =>
      parseRepositoryAddress(text, {
        webUrl,
        isRepositoryName,
        // Pages of a project are below `/-/`, which no part of a name can be.
        split: (path) => {
          const [fullName = '', rest = ''] = path.split(/\/-(?:\/|$)(.*)/s);
          return { fullName, rest: rest === '' ? [] : rest.split('/') };
        },
      }),
    pageUrl: (fullName) => `${webUrl}/${fullName}`,
    cloneUrl: (fullName) => `${webUrl}/${fullName}.git`,
    isAt: (asked, at) => `${asked}:` === protocol && at.toLowerCase() === host,
    author: ({ id, login, displayName }) => ({
      name: displayName ?? login,
      email: `${id}-${login}@users.noreply.${hostname}`,
    }),

    authorizationUrl: () => {
      throw noApp();
    },
    redeem: () => Promise.reject(noApp()),
    refresh: () => Promise.reject(noApp()),
    endGrant: () => Promise.reject(noApp()),
    scopedCredential: () => Promise.reject(noApp()),

    // A self-managed one can give its tokens any prefix, or none.
    isPersonalToken: (token) => !isPublic || token.startsWith('glpat-'),
    viewer: (token) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        const user = await read(await request('/user', bearer(token), { signal }), User);
        // Not every kind of token may ask about itself.
        const info = await ifVisible(async () =>
          read(await request('/personal_access_tokens/self', bearer(token), { signal }), TokenInfo),
        );
        // A date, on which it ends at the start of the day.
        const ends = new Date(info?.expires_at ?? Number.NaN);
        return {
          id: String(user.id),
          login: user.username,
          displayName: user.name === '' ? null : (user.name ?? null),
          tokenExpiresAt: Number.isNaN(ends.getTime()) ? null : ends,
          missing: missingIn(info),
        };
      }),
    // A token here has scopes, and says so itself.
    check: (token, _auth, fullName) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        const info = await ifVisible(async () =>
          read(await request('/personal_access_tokens/self', bearer(token), { signal }), TokenInfo),
        );
        if (fullName !== undefined) await request(projectPath(fullName), bearer(token), { signal });
        return { repository: fullName ?? null, missing: missingIn(info) };
      }),
    gitAccess: (fullName, credential, wants) => guarded(() => gitAccess(fullName, credential, wants)),
    listRepositories: (token) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        const items: GitRepository[] = [];
        for (let page = 1; page <= MAX_PAGES; page++) {
          const query = new URLSearchParams({
            membership: 'true',
            order_by: 'last_activity_at',
            per_page: String(PAGE),
            page: String(page),
          });
          const response = await request(`/projects?${query.toString()}`, bearer(token), { signal });
          items.push(...(await read(response, z.array(Project))).map(toRepository));
          if (!response.headers.get('x-next-page')) return { items, truncated: false };
        }
        return { items, truncated: true };
      }),
    getRepository: (token, fullName) =>
      guarded(() =>
        ifVisible(async () => {
          const signal = AbortSignal.timeout(deadlineMs);
          return toRepository(
            await read(await request(projectPath(fullName), bearer(token), { signal }), Project),
          );
        }),
      ),
    listBranches: (token, fullName, { startsWith = '', page, limit }) =>
      guarded(async () => {
        const query = new URLSearchParams({ per_page: String(limit), page: String(page) });
        if (startsWith !== '') query.set('search', `^${startsWith}`);
        const path = `${projectPath(fullName)}/repository/branches?${query.toString()}`;
        const response = await request(path, bearer(token), { signal: AbortSignal.timeout(deadlineMs) });
        const items = (await read(response, z.array(Branch))).map((branch) => ({
          name: branch.name,
          commit: branch.commit.id,
        }));
        return { items, hasMore: Boolean(response.headers.get('x-next-page')) };
      }),

    readFiles: (token, fullName, { ref, path, ...input }) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        const authorization = token === null ? null : bearer(token);
        const get = async (where: string) => {
          const response = await ifVisible(() =>
            request(`${projectPath(fullName)}/repository${where}`, authorization, { signal, also: [400] }),
          );
          if (!response?.ok) throw noSuchFolder(name);
          return response;
        };
        const named = encodeURIComponent(ref ?? 'HEAD');
        const { id: commit } = await read(await get(`/commits/${named}`), Commit);
        const found: z.infer<typeof TreeEntry>[] = [];
        let more = true;
        for (let page = 1; more && page <= MAX_PAGES; page++) {
          const query = new URLSearchParams({
            ref: commit,
            path,
            recursive: 'true',
            per_page: String(PAGE),
            page: String(page),
          });
          const response = await get(`/tree?${query.toString()}`);
          found.push(...(await read(response, z.array(TreeEntry))));
          more = (response.headers.get('x-next-page') ?? '') !== '';
        }
        const start = path === '' ? 0 : path.length + 1;
        // Without symbolic links and other repositories.
        const entries = found
          .filter(({ type, mode }) => type === 'blob' && mode !== '120000')
          .map((entry) => ({
            path: entry.path.slice(start),
            executable: entry.mode === '100755',
            bytes: null,
            id: entry.id,
          }));
        if (entries.length === 0) throw noSuchFolder(name);
        const files = await readChosen(name, entries, input, async (entry) =>
          Buffer.from((await read(await get(`/blobs/${entry.id}`), Blob)).content, 'base64'),
        );
        return { commit, files, truncated: more };
      }),

    readArchive: (token, fullName, ref) =>
      guarded(async () => {
        const authorization = token === null ? null : bearer(token);
        const repository = `${projectPath(fullName)}/repository`;
        const options = { signal: AbortSignal.timeout(deadlineMs), also: [400] };
        const named = encodeURIComponent(ref ?? 'HEAD');
        const found = await ifVisible(() =>
          request(`${repository}/commits/${named}`, authorization, options),
        );
        if (!found?.ok) throw noSuchFolder(name);
        const { id: commit } = await read(found, Commit);
        return { commit, zip: await download(`${repository}/archive.zip?sha=${commit}`, authorization) };
      }),

    openPullRequest: (token, fullName, { head, base, title, body, draft }) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        const path = `${projectPath(fullName)}/merge_requests`;
        const response = await request(path, bearer(token), {
          method: 'POST',
          body: {
            source_branch: head,
            target_branch: base,
            // How GitLab marks a draft.
            title: draft ? `Draft: ${title}` : title,
            description: body,
          },
          signal,
          also: [400, 403, 409, 422],
        });
        if (response.status === 403)
          throw pullRequestNotAllowed(name, 'merge request', `${API_SCOPE} (scope)`);
        if (response.status === 409) {
          // One that is open already is what was wanted.
          const query = new URLSearchParams({ state: 'opened', source_branch: head, target_branch: base });
          const found = await read(
            await request(`${path}?${query.toString()}`, bearer(token), { signal }),
            z.array(MergeRequest),
          );
          if (found[0]) return { pullRequest: toPullRequest(found[0]), created: false };
        }
        if (response.status >= 400) throw pullRequestRefused(name, 'merge request');
        return { pullRequest: toPullRequest(await read(response, MergeRequest)), created: true };
      }),
    getPullRequest: (token, fullName, number) =>
      guarded(async () => {
        const path = `${projectPath(fullName)}/merge_requests/${String(number)}`;
        const response = await request(path, bearer(token), { signal: AbortSignal.timeout(deadlineMs) });
        return toPullRequest(await read(response, MergeRequest));
      }),

    credential: (token, expiresAt) => ({ username: 'oauth2', password: token, expiresAt }),
  };
}
