import type { OutboundFetch } from '@yoke/config/outbound';
import type { GitBranch, GitRepository } from '@yoke/contracts';
import {
  type AuthorizationServer,
  authorizationUrl,
  type OAuthClient,
  type OAuthOptions,
  redeemCode,
  refreshGrant,
} from '@yoke/oauth';
import { z } from 'zod';
import { parseRepositoryAddress } from './address.ts';
import { GitHostError } from './errors.ts';
import type { GitCredential, GitHost, GitHostApp, HostPullRequest } from './host.ts';
import {
  bearer,
  createRest,
  ifVisible,
  noSuchFolder,
  pullRequestNotAllowed,
  pullRequestRefused,
  readChosen,
} from './rest.ts';

export const GITHUB_URL = 'https://github.com';
export const GITHUB_API_URL = 'https://api.github.com';

export interface GitHubOptions {
  /** Where people sign in and git clones from. */
  webUrl?: string;
  /** For GitHub Enterprise Server `<webUrl>/api/v3`. */
  apiUrl?: string;
  /** For everything that one call does. */
  deadlineMs?: number;
}

const PAGE = 100;
/** Pages that are read at once, and in total. Whoever reaches more searches by the whole name. */
const AT_ONCE = 5;
const MAX_PAGES = 20;

/** What a session needs, and nothing else: the App may have been given more. */
const READ_WRITE = { contents: 'write', metadata: 'read' };
const READ_ONLY = { contents: 'read', metadata: 'read' };

/** The permissions of a fine-grained token, as its page at GitHub calls them. */
const PERMISSIONS: Record<string, string> = {
  contents: 'Contents',
  pull_requests: 'Pull requests',
  metadata: 'Metadata',
  workflows: 'Workflows',
  checks: 'Checks',
  statuses: 'Commit statuses',
  administration: 'Administration',
  issues: 'Issues',
};
const LEVELS: Record<string, string> = { read: 'Read-only', write: 'Read and write', admin: 'Admin' };
const permission = (name: string, level: string) =>
  `${PERMISSIONS[name] ?? name.replaceAll('_', ' ')}: ${LEVELS[level] ?? level}`;
const WRITE_CONTENTS = permission('contents', 'write');
const WRITE_PULLS = permission('pull_requests', 'write');
/** The pages of a repository. Anything else after its name is an address that does not exist. */
const PAGES = new Set(
  'actions blame blob branches commit commits compare discussions edit graphs issues labels milestones network packages projects pull pulls pulse raw releases security settings stargazers tags tree watchers wiki'.split(
    ' ',
  ),
);
const isPage = (name: string | undefined) => name === undefined || PAGES.has(name);
const CLASSIC_SCOPE = 'repo (scope of a classic token)';

const User = z.object({ id: z.number(), login: z.string(), name: z.string().nullish() });
const Repository = z.object({
  full_name: z.string(),
  private: z.boolean(),
  default_branch: z.string(),
  description: z.string().nullish(),
  pushed_at: z.string().nullish(),
  archived: z.boolean().nullish(),
  fork: z.boolean().nullish(),
  permissions: z.object({ push: z.boolean().nullish() }).nullish(),
});
const Installations = z.object({
  installations: z.array(
    z.object({
      id: z.number(),
      suspended_at: z.string().nullish(),
      permissions: z.record(z.string(), z.string()).nullish(),
    }),
  ),
});
const InstallationRepositories = z.object({
  total_count: z.number(),
  repositories: z.array(Repository),
});
const Branch = z.object({ name: z.string(), commit: z.object({ sha: z.string() }) });
const Ref = z.object({ ref: z.string(), object: z.object({ sha: z.string() }) });
const Commit = z.object({ sha: z.string() });
const Tree = z.object({
  tree: z.array(
    z.object({
      path: z.string(),
      mode: z.string(),
      type: z.string(),
      sha: z.string(),
      size: z.number().nullish(),
    }),
  ),
  truncated: z.boolean().nullish(),
});
const Blob = z.object({ content: z.string(), encoding: z.literal('base64') });
const Pull = z.object({
  number: z.number().int().positive(),
  html_url: z.url({ protocol: /^https?$/ }),
  title: z.string(),
  state: z.string(),
  draft: z.boolean().nullish(),
  merged_at: z.string().nullish(),
  head: z.object({ ref: z.string(), sha: z.string() }),
  base: z.object({ ref: z.string() }),
});
const CheckRuns = z.object({
  check_runs: z.array(z.object({ status: z.string(), conclusion: z.string().nullish() })),
});
const CommitStatus = z.object({ state: z.string(), total_count: z.number() });
const ScopedToken = z.object({ token: z.string().min(1), expires_at: z.string().nullish() });

const toRepository = (found: z.infer<typeof Repository>): GitRepository => ({
  fullName: found.full_name,
  private: found.private,
  defaultBranch: found.default_branch,
  description: found.description ?? null,
  pushedAt: toDate(found.pushed_at)?.toISOString() ?? null,
  archived: found.archived ?? false,
  fork: found.fork ?? false,
  canPush: found.permissions?.push ?? null,
});

/** GitHub also writes `2026-12-29 12:00:00 UTC` and `2026-12-29 12:00:00 +0000`. */
function toDate(text: string | null | undefined): Date | null {
  if (text === null || text === undefined) return null;
  const at = new Date(text);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** The words that GitHub uses instead of those of RFC 6749. */
const TOKEN_ERRORS: Record<string, string> = {
  bad_verification_code: 'invalid_grant',
  bad_refresh_token: 'invalid_grant',
  incorrect_client_credentials: 'invalid_client',
};

/** GitHub answers a refused token request with status 200, which would read like a success. */
const withStandardErrors =
  (fetch: OutboundFetch): OutboundFetch =>
  async (url, init) => {
    const response = await fetch(url, init);
    if (response.status !== 200) return response;
    const text = await response.text();
    const { headers } = response;
    let error: unknown;
    try {
      ({ error } = JSON.parse(text) as { error?: unknown });
    } catch {
      // Not JSON: whoever reads it says so.
    }
    if (typeof error !== 'string') return new Response(text, { status: 200, headers });
    return Response.json({ error: TOKEN_ERRORS[error] ?? 'invalid_request' }, { status: 400 });
  };

/** GitHub.com, or a GitHub Enterprise Server. */
export function createGitHub({
  webUrl: givenWebUrl = GITHUB_URL,
  apiUrl: givenApiUrl = GITHUB_API_URL,
  deadlineMs = 20_000,
}: GitHubOptions = {}): GitHost {
  const webUrl = givenWebUrl.replace(/\/+$/, '');
  const apiUrl = givenApiUrl.replace(/\/+$/, '');
  const { protocol, host } = new URL(webUrl);
  const name = host === new URL(GITHUB_URL).host ? 'GitHub' : `GitHub (${host})`;
  // Another address than GitHub's own comes from whoever runs the installation, never from a tenant.
  const allowPrivate = webUrl !== GITHUB_URL || apiUrl !== GITHUB_API_URL;
  /** GitHub names the permission that a call needs, and where a token is authorized for single sign-on. */
  const explain = ({ status, headers }: Response): GitHostError | undefined => {
    if (status !== 403) return undefined;
    if (headers.get('x-github-sso')?.startsWith('required')) {
      const why = `${name} wants the token to be authorized for the single sign-on of this organization first`;
      return new GitHostError('sso_required', why);
    }
    // Several ways are separated by semicolons, and what one of them needs by commas.
    const [way = ''] = (headers.get('x-accepted-github-permissions') ?? '').split(';');
    const needed = [...way.matchAll(/([a-z_]{1,40})=(read|write|admin)/g)].map(([, what = '', level = '']) =>
      permission(what, level),
    );
    if (needed.length === 0) return undefined;
    const message = `the ${name} token needs the permission ${needed.join(' and ')}`;
    return new GitHostError('permission_missing', message, needed);
  };
  const { outbound, request, read, guarded, gitAccess, download } = createRest({
    name,
    webUrl,
    apiUrl,
    allowPrivate,
    deadlineMs,
    explain,
    headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
  });

  const server: AuthorizationServer = {
    issuer: `${webUrl}/login/oauth`,
    authorizationEndpoint: `${webUrl}/login/oauth/authorize`,
    tokenEndpoint: `${webUrl}/login/oauth/access_token`,
    registrationEndpoint: null,
    revocationEndpoint: null,
    tokenAuthMethods: ['client_secret_post'],
    // It does today, but an Enterprise Server may be older.
    namesIssuer: false,
  };
  const clientOf = ({ clientId, clientSecret }: GitHostApp): OAuthClient => ({
    clientId,
    clientSecret,
    authMethod: 'client_secret_post',
  });
  const oauthOptions = (): OAuthOptions => {
    const signal = AbortSignal.timeout(deadlineMs);
    const fetch = withStandardErrors((url, init) => outbound(url, { ...init, signal }));
    return { fetch, allowInsecure: allowPrivate };
  };
  const basic = ({ clientId, clientSecret }: GitHostApp) =>
    `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
  const repositoryPath = (fullName: string) =>
    `/repos/${fullName.split('/').map(encodeURIComponent).join('/')}`;

  /** The pages from the second on, a few at a time. */
  async function inTurns<T>(pages: (() => Promise<T[]>)[]): Promise<T[]> {
    const found: T[] = [];
    for (let at = 0; at < pages.length; at += AT_ONCE) {
      const group = await Promise.all(pages.slice(at, at + AT_ONCE).map((load) => load()));
      found.push(...group.flat());
    }
    return found;
  }

  async function ofInstallations(authorization: string, signal: AbortSignal) {
    const all = `/user/installations?per_page=${String(PAGE)}`;
    const { installations } = await read(await request(all, authorization, { signal }), Installations);
    const load = async (id: number, page: number) => {
      const path = `/user/installations/${String(id)}/repositories?per_page=${String(PAGE)}&page=${String(page)}`;
      return read(await request(path, authorization, { signal }), InstallationRepositories);
    };
    const active = installations.filter(({ suspended_at: suspended }) => !suspended);
    const usable = active.slice(0, MAX_PAGES);
    const more: (() => Promise<z.infer<typeof Repository>[]>)[] = [];
    const first = await inTurns(
      usable.map(({ id }) => async () => {
        const page = await load(id, 1);
        for (let next = 2; next <= Math.ceil(page.total_count / PAGE); next++) {
          more.push(async () => (await load(id, next)).repositories);
        }
        return page.repositories;
      }),
    );
    const left = Math.max(0, MAX_PAGES - usable.length);
    const rest = await inTurns(more.slice(0, left));
    return { found: [...first, ...rest], truncated: more.length > left || active.length > usable.length };
  }

  async function ofPerson(authorization: string, signal: AbortSignal) {
    const load = (page: number) =>
      request(`/user/repos?sort=pushed&per_page=${String(PAGE)}&page=${String(page)}`, authorization, {
        signal,
      });
    const first = await load(1);
    const last = Number(/[?&]page=(\d+)[^>]*>; rel="last"/.exec(first.headers.get('link') ?? '')?.[1] ?? 1);
    const pages = Array.from({ length: Math.min(last, MAX_PAGES) - 1 }, (_, index) => index + 2);
    const rest = await inTurns(pages.map((page) => async () => read(await load(page), z.array(Repository))));
    return { found: [...(await read(first, z.array(Repository))), ...rest], truncated: last > MAX_PAGES };
  }

  /**
   * What checks say about a commit. GitHub has two kinds of them, and a token may be allowed to see one,
   * both or none.
   */
  async function checksOf(
    fullName: string,
    sha: string,
    authorization: string,
    signal: AbortSignal,
  ): Promise<HostPullRequest['checks']> {
    const commit = `${repositoryPath(fullName)}/commits/${encodeURIComponent(sha)}`;
    const load = <Schema extends z.ZodType>(path: string, schema: Schema) =>
      ifVisible(async () => read(await request(`${commit}${path}`, authorization, { signal }), schema));
    const [runs, status] = await Promise.all([
      load(`/check-runs?per_page=${String(PAGE)}`, CheckRuns),
      load('/status', CommitStatus),
    ]);
    const found = (runs?.check_runs ?? []).map(({ status: at, conclusion }) =>
      at !== 'completed'
        ? 'pending'
        : ['success', 'neutral', 'skipped'].includes(conclusion ?? '')
          ? 'passing'
          : 'failing',
    );
    if (status && status.total_count > 0) {
      found.push(status.state === 'success' ? 'passing' : status.state === 'pending' ? 'pending' : 'failing');
    }
    return (['failing', 'pending', 'passing'] as const).find((state) => found.includes(state)) ?? null;
  }
  const toPullRequest = (pull: z.infer<typeof Pull>, checks: HostPullRequest['checks']): HostPullRequest => ({
    number: pull.number,
    url: pull.html_url,
    title: pull.title,
    state: pull.merged_at ? 'merged' : pull.state === 'open' ? 'open' : 'closed',
    draft: pull.draft ?? false,
    checks,
    head: pull.head.ref,
    base: pull.base.ref,
  });

  const isRepositoryName = (fullName: string) =>
    /^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:_[A-Za-z0-9]+)?\/[A-Za-z0-9._-]{1,100}$/.test(fullName) &&
    !/\/\.{1,2}$/.test(fullName) &&
    !/\.git$/i.test(fullName);

  return {
    kind: 'github',
    name,
    webUrl,
    takesApp: true,
    pullRequestName: 'pull request',
    newTokenUrl: `${webUrl}/settings/personal-access-tokens/new`,
    installUrl: (slug) => `${webUrl}/apps/${encodeURIComponent(slug)}/installations/new`,

    isRepositoryName,
    parseAddress: (text) =>
      parseRepositoryAddress(text, {
        webUrl,
        isRepositoryName,
        split: (path) => {
          const [owner, repository, ...rest] = path.split('/');
          if (!owner || !repository || !isPage(rest[0])) return undefined;
          return { fullName: `${owner}/${repository}`, rest };
        },
      }),
    pageUrl: (fullName) => `${webUrl}/${fullName}`,
    cloneUrl: (fullName) => `${webUrl}/${fullName}.git`,
    isAt: (asked, at) => `${asked}:` === protocol && at.toLowerCase() === host,
    author: ({ id, login, displayName }) => {
      const domain =
        host === 'github.com' ? 'users.noreply.github.com' : `users.noreply.${new URL(webUrl).hostname}`;
      return { name: displayName ?? login, email: `${id}+${login}@${domain}` };
    },

    authorizationUrl: (app, { redirectUri, state, verifier }) =>
      authorizationUrl(server, {
        clientId: app.clientId,
        redirectUri,
        state,
        verifier,
        // Gives a token that ends, and one to renew it, whatever the App is set to.
        scopes: ['offline_access'],
        resource: null,
      }),
    redeem: (app, { callback, redirectUri, state, verifier, now }) =>
      guarded(() => {
        const context = { server, client: clientOf(app), resource: null, now };
        return redeemCode(context, { callback, redirectUri, state, verifier }, oauthOptions());
      }),
    refresh: (app, grant, now) =>
      guarded(() =>
        refreshGrant({ server, client: clientOf(app), resource: null, now }, grant, oauthOptions()),
      ),
    endGrant: (app, accessToken) =>
      guarded(async () => {
        await request(`/applications/${encodeURIComponent(app.clientId)}/grant`, basic(app), {
          method: 'DELETE',
          body: { access_token: accessToken },
          signal: AbortSignal.timeout(deadlineMs),
          also: [404, 422],
        });
      }),

    // The classic ones reach every repository of the person. Some organizations take no others.
    isPersonalToken: (token) => /^(?:github_pat_|ghp_)/.test(token),
    viewer: (token) =>
      guarded(async () => {
        const response = await request('/user', bearer(token), { signal: AbortSignal.timeout(deadlineMs) });
        const user = await read(response, User);
        const expiry = response.headers.get('github-authentication-token-expiration');
        // Only classic tokens have scopes.
        const scopes = token.startsWith('ghp_') ? response.headers.get('x-oauth-scopes') : null;
        const lacks = scopes !== null && !scopes.split(/,\s*/).includes('repo');
        return {
          id: String(user.id),
          login: user.login,
          displayName: user.name === '' ? null : (user.name ?? null),
          tokenExpiresAt: toDate(expiry),
          missing: lacks ? [CLASSIC_SCOPE] : [],
        };
      }),
    check: (token, auth, fullName) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        const missing = new Set<string>();
        if (auth === 'app') {
          const all = `/user/installations?per_page=${String(PAGE)}`;
          const { installations } = await read(await request(all, bearer(token), { signal }), Installations);
          for (const { permissions } of installations) {
            if (permissions && permissions['contents'] !== 'write') missing.add(WRITE_CONTENTS);
            if (permissions && permissions['pull_requests'] !== 'write') missing.add(WRITE_PULLS);
          }
          return { repository: null, missing: [...missing].sort() };
        }
        let tried: GitRepository | undefined;
        if (fullName === undefined) {
          const path = `/user/repos?sort=pushed&per_page=${String(PAGE)}`;
          const mine = await read(await request(path, bearer(token), { signal }), z.array(Repository));
          const usable = mine
            .map(toRepository)
            .filter(({ archived, canPush }) => !archived && canPush !== false);
          // Anybody may read the pull requests of a public one, so that tells nothing about the token.
          tried = usable.find((repository) => repository.private) ?? usable[0];
        } else {
          const response = await request(repositoryPath(fullName), bearer(token), { signal });
          tried = toRepository(await read(response, Repository));
        }
        if (!tried) return { repository: null, missing: [] };
        const credential = { username: 'x-access-token', password: token, expiresAt: null };
        const [push] = await Promise.all([
          gitAccess(tried.fullName, credential, 'write'),
          request(`${repositoryPath(tried.fullName)}/pulls?per_page=1`, bearer(token), { signal }).catch(
            (error: unknown) => {
              if (!(error instanceof GitHostError) || error.problem !== 'permission_missing') throw error;
              missing.add(WRITE_PULLS);
            },
          ),
        ]);
        if (!push && tried.canPush !== false && !tried.archived) missing.add(WRITE_CONTENTS);
        return { repository: tried.fullName, missing: [...missing].sort() };
      }),
    gitAccess: (fullName, credential, wants) => guarded(() => gitAccess(fullName, credential, wants)),
    listRepositories: (token, auth) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        const { found, truncated } = await (auth === 'app' ? ofInstallations : ofPerson)(
          bearer(token),
          signal,
        );
        const byName = new Map(found.map((repository) => [repository.full_name, toRepository(repository)]));
        const items = [...byName.values()].sort((a, b) => (b.pushedAt ?? '').localeCompare(a.pushedAt ?? ''));
        return { items, truncated };
      }),
    getRepository: (token, fullName) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        return ifVisible(async () => {
          const response = await request(repositoryPath(fullName), bearer(token), { signal });
          return toRepository(await read(response, Repository));
        });
      }),
    listBranches: (token, fullName, { startsWith = '', page, limit }) =>
      guarded(async (): Promise<{ items: GitBranch[]; hasMore: boolean }> => {
        const signal = AbortSignal.timeout(deadlineMs);
        const paging = `per_page=${String(limit)}&page=${String(page)}`;
        const get = (path: string) =>
          request(`${repositoryPath(fullName)}${path}`, bearer(token), { signal });
        if (startsWith === '') {
          const response = await get(`/branches?${paging}`);
          const items = (await read(response, z.array(Branch))).map((branch) => ({
            name: branch.name,
            commit: branch.commit.sha,
          }));
          return { items, hasMore: (response.headers.get('link') ?? '').includes('rel="next"') };
        }
        // Gives all of them at once.
        const prefix = startsWith.split('/').map(encodeURIComponent).join('/');
        const refs = await read(await get(`/git/matching-refs/heads/${prefix}`), z.array(Ref));
        const start = (page - 1) * limit;
        const items = refs
          .slice(start, start + limit)
          .map(({ ref, object }) => ({ name: ref.replace(/^refs\/heads\//, ''), commit: object.sha }));
        return { items, hasMore: refs.length > start + limit };
      }),

    readFiles: (token, fullName, { ref, path, ...input }) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        const authorization = token === null ? null : bearer(token);
        const get = async <Schema extends z.ZodType>(where: string, schema: Schema) => {
          // Status 422: this is not the name of any commit. 409: the repository is empty.
          const options = { signal, also: [409, 422] };
          const response = await ifVisible(() =>
            request(`${repositoryPath(fullName)}${where}`, authorization, options),
          );
          if (!response?.ok) throw noSuchFolder(name);
          return read(response, schema);
        };
        // One file of its changes is enough: only the commit is of interest.
        const { sha: commit } = await get(`/commits/${encodeURIComponent(ref ?? 'HEAD')}?per_page=1`, Commit);
        let sha = commit;
        for (const part of path.split('/').filter((name) => name !== '')) {
          const { tree } = await get(`/git/trees/${sha}`, Tree);
          const folder = tree.find((entry) => entry.path === part && entry.type === 'tree');
          if (!folder) throw noSuchFolder(name);
          sha = folder.sha;
        }
        const { tree, truncated } = await get(`/git/trees/${sha}?recursive=1`, Tree);
        // Without symbolic links and other repositories.
        const entries = tree
          .filter(({ type, mode }) => type === 'blob' && mode !== '120000')
          .map((entry) => ({
            path: entry.path,
            executable: entry.mode === '100755',
            bytes: entry.size ?? null,
            sha: entry.sha,
          }));
        const files = await readChosen(name, entries, input, async (entry) =>
          Buffer.from((await get(`/git/blobs/${entry.sha}`, Blob)).content, 'base64'),
        );
        return { commit, files, truncated: truncated ?? false };
      }),

    readArchive: (token, fullName, ref) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        const authorization = token === null ? null : bearer(token);
        const path = `${repositoryPath(fullName)}/commits/${encodeURIComponent(ref ?? 'HEAD')}?per_page=1`;
        const found = await ifVisible(() => request(path, authorization, { signal, also: [409, 422] }));
        if (!found?.ok) throw noSuchFolder(name);
        const { sha: commit } = await read(found, Commit);
        return {
          commit,
          zip: await download(`${repositoryPath(fullName)}/zipball/${commit}`, authorization),
        };
      }),

    openPullRequest: (token, fullName, { head, base, title, body, draft }) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        const path = `${repositoryPath(fullName)}/pulls`;
        const [owner = ''] = fullName.split('/');
        const ask = async (asDraft: boolean) => {
          const input = { head, base, title, body, draft: asDraft };
          try {
            return await request(path, bearer(token), { method: 'POST', body: input, signal, also: [422] });
          } catch (error) {
            const refused = error instanceof GitHostError && error.problem === 'no_access';
            throw refused ? pullRequestNotAllowed(name, 'pull request', WRITE_PULLS) : error;
          }
        };
        let response = await ask(draft);
        if (response.status === 422) {
          // One that is open already is what was wanted.
          const query = new URLSearchParams({ state: 'open', head: `${owner}:${head}`, base });
          const found = await read(
            await request(`${path}?${query.toString()}`, bearer(token), { signal }),
            z.array(Pull),
          );
          if (found[0]) return { pullRequest: toPullRequest(found[0], null), created: false };
          // Not every plan has drafts.
          if (draft) response = await ask(false);
          if (response.status === 422) throw pullRequestRefused(name, 'pull request');
        }
        return { pullRequest: toPullRequest(await read(response, Pull), null), created: true };
      }),
    getPullRequest: (token, fullName, number) =>
      guarded(async () => {
        const signal = AbortSignal.timeout(deadlineMs);
        const path = `${repositoryPath(fullName)}/pulls/${String(number)}`;
        const pull = await read(await request(path, bearer(token), { signal }), Pull);
        const checks =
          pull.state === 'open' ? await checksOf(fullName, pull.head.sha, bearer(token), signal) : null;
        return toPullRequest(pull, checks);
      }),

    scopedCredential: (app, accessToken, fullName) =>
      guarded(async (): Promise<GitCredential> => {
        const signal = AbortSignal.timeout(deadlineMs);
        const [target, repository] = fullName.split('/');
        const ask = (permissions: Record<string, string>) =>
          request(`/applications/${encodeURIComponent(app.clientId)}/token/scoped`, basic(app), {
            method: 'POST',
            body: { access_token: accessToken, target, repositories: [repository], permissions },
            signal,
            also: [404, 422],
          });
        let response = await ask(READ_WRITE);
        // The App may have been registered with less.
        if (response.status === 422) response = await ask(READ_ONLY);
        if (response.status === 404) {
          throw new GitHostError('token_refused', `${name} does not know the sign-in any more`);
        }
        if (response.status === 422) {
          throw new GitHostError('no_access', 'the App is not installed for this repository');
        }
        const { token, expires_at: expires } = await read(response, ScopedToken);
        return { username: 'x-access-token', password: token, expiresAt: toDate(expires) };
      }),
    credential: (token, expiresAt) => ({ username: 'x-access-token', password: token, expiresAt }),
  };
}
