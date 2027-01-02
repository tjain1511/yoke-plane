import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createGunzip } from 'node:zlib';

/** Ways to misbehave. Change them at any time through `faults`. */
export interface GitHostFaults {
  /** Refuses every refresh with this error, with status 200 as GitHub does. */
  refreshError: string | null;
  /** Answers every request of the API and of git with this status. */
  status: number | null;
  /** Says that there were too many requests. */
  rateLimited: boolean;
}

interface Person {
  id: number;
  login: string;
  name: string | null;
}
interface HostedRepository {
  fullName: string;
  private: boolean;
  /** Who may read it, and who may also push. */
  readers: Set<string>;
  writers: Set<string>;
  directory: string;
  pushedAt: string;
  pullRequests: HostedPullRequest[];
}
/** A pull request, or a merge request for whoever asks like a client of GitLab. */
export interface HostedPullRequest {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  draft: boolean;
  state: 'open' | 'merged' | 'closed';
  checks: 'pending' | 'passing' | 'failing' | null;
  author: string;
}
/** A request to the API about one repository, from somebody who may see it. */
interface ApiCall {
  url: URL;
  path: string[];
  body: string;
  token: Token;
  repository: HostedRepository;
}
interface App {
  clientId: string;
  clientSecret: string;
  slug: string;
  redirectUri: string;
  /** Repositories that it is installed on. */
  installedOn: Set<string>;
  contents: 'read' | 'write';
  /** Whether it was registered with the permission for pull requests. */
  pullRequests: boolean;
}
interface Token {
  login: string;
  /** Null: every repository that the person reaches. */
  repositories: string[] | null;
  write: boolean;
  /** Whether a fine-grained one has the permission for pull requests. */
  pullRequests?: boolean;
  /** Of a classic one. */
  scopes?: string[];
  expiresAt: number | null;
  /** The App it was made for. Null for a personal one. */
  clientId: string | null;
  scoped: boolean;
  revoked: boolean;
}

export interface GitHostFixture {
  /** Where people sign in and git clones from. */
  url: string;
  /** Of the REST API. The one of GitLab is at `<url>/api/v4`. */
  apiUrl: string;
  faults: GitHostFaults;
  counts: { refreshes: number; scopedTokens: number; grantsEnded: number; apiCalls: number };
  /** What git asked for: `<login or anonymous> <service> <repository>`. */
  gitRequests: string[];
  /** Every code, token and client secret that was ever given out, for searches. */
  issued: string[];
  /** How long tokens of the App work, in seconds. */
  tokenSeconds: number;
  addPerson: (login: string, name?: string) => void;
  /** Makes a repository with one commit on `main`. `branches` have a file `BRANCH` with their name. */
  addRepository: (input: {
    fullName: string;
    private?: boolean;
    files?: Record<string, string>;
    branches?: string[];
    readers?: string[];
    writers?: string[];
  }) => Promise<void>;
  /** Repositories that are only listed. Nothing can be cloned from them. */
  addManyRepositories: (count: number, reader: string) => void;
  setAccess: (fullName: string, login: string, access: 'none' | 'read' | 'write') => void;
  addApp: (input: {
    clientId: string;
    clientSecret: string;
    slug: string;
    redirectUri: string;
    installedOn: string[];
    contents?: 'read' | 'write';
    pullRequests?: boolean;
  }) => void;
  /** Gives out a fine-grained personal access token. */
  addPersonalToken: (input: {
    login: string;
    repositories?: string[];
    write?: boolean;
    pullRequests?: boolean;
    expiresAt?: Date;
  }) => string;
  /** Gives out a classic one, which reaches everything that the person does. */
  addClassicToken: (input: { login: string; scopes?: string[] }) => string;
  /** Gives a repository another name. The old one leads there, as at GitHub. */
  renameRepository: (from: string, to: string) => void;
  /** The same as GitLab makes them. */
  addGitLabToken: (input: { login: string; write?: boolean; expiresAt?: Date }) => string;
  pullRequests: (fullName: string) => HostedPullRequest[];
  /** What somebody does with one at the host. */
  changePullRequest: (fullName: string, number: number, change: Partial<HostedPullRequest>) => void;
  /** Makes the host refuse all tokens that it gave out, or those of one person. New ones can be had by refreshing. */
  expireTokens: (login?: string) => void;
  /** Ends what everybody authorized the Apps for, as they can in their settings there. */
  endGrants: () => void;
  /** Runs git on the repository as the host has it, and returns what it printed. */
  git: (fullName: string, ...args: string[]) => string;
  /** Another commit on `main` with these files. */
  commit: (fullName: string, files: Record<string, string>) => Promise<void>;
  close: () => Promise<void>;
}

const escaped = (text: string) =>
  text.replace(/[&<>"]/g, (character) => `&#${String(character.charCodeAt(0))};`);
const signInPage = (query: URLSearchParams) => `<!doctype html>
<html lang="en">
  <head><title>Authorize the test App</title></head>
  <body>
    <main>
      <h1>Authorize the test App</h1>
      <form method="get">
        ${[...query].map(([name, value]) => `<input type="hidden" name="${escaped(name)}" value="${escaped(value)}">`).join('')}
        <label>Login <input name="login" required></label>
        <button>Authorize</button>
        <button name="deny" value="1" formnovalidate>Cancel</button>
      </form>
    </main>
  </body>
</html>`;

const GIT_ENVIRONMENT = {
  PATH: process.env['PATH'] ?? '',
  HOME: '/nonexistent',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.test',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.test',
};
function git(cwd: string, ...args: string[]): string {
  const { status, stdout, stderr, error } = spawnSync('git', args, {
    cwd,
    env: GIT_ENVIRONMENT,
    encoding: 'utf8',
  });
  if (error) throw error;
  if (status !== 0) throw new Error(`git ${args.join(' ')}: ${stderr}`);
  return stdout.trim();
}

/**
 * A git host in this process that answers like GitHub: the sign-in of a GitHub App, the few calls of the
 * REST API that the platform uses, and git over HTTP. Needs git. People are not asked anything: the
 * browser says who it is with `login=<name>` on the authorization address, or refuses with `deny=1`.
 */
export async function startGitHostFixture({
  host = '127.0.0.1',
  port = 0,
  publicUrl,
  mark = 'synthetic-git',
}: {
  host?: string;
  port?: number;
  publicUrl?: string;
  /** Part of every token. */
  mark?: string;
} = {}): Promise<GitHostFixture> {
  const root = await mkdtemp(join(tmpdir(), 'yoke-git-host-'));
  const people = new Map<string, Person>();
  const repositories = new Map<string, HostedRepository>();
  /** Old names, and what they are now. */
  const renamed = new Map<string, string>();
  const apps = new Map<string, App>();
  const codes = new Map<
    string,
    { login: string; clientId: string; challenge: string; redirectUri: string }
  >();
  const tokens = new Map<string, Token>();
  const refreshTokens = new Map<string, { login: string; clientId: string; used: boolean }>();
  const open = new Set<ServerResponse>();

  const issue = (prefix: string): string => {
    const value = `${prefix}${mark}${randomBytes(18).toString('hex')}`;
    fixture.issued.push(value);
    return value;
  };
  const json = (response: ServerResponse, status: number, body: unknown, headers = {}) => {
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(JSON.stringify(body));
  };
  const person = (login: string): Person => {
    const known = people.get(login);
    if (known) return known;
    const added = { id: 1000 + people.size, login, name: null };
    people.set(login, added);
    return added;
  };
  const tokenOf = (value: string | undefined): Token | undefined => {
    const token = tokens.get(value ?? '');
    const over = token?.expiresAt != null && token.expiresAt <= Date.now();
    return token && !token.revoked && !over ? token : undefined;
  };
  const find = (fullName: string): HostedRepository | undefined => repositories.get(fullName.toLowerCase());
  const reaches = (token: Token, repository: HostedRepository): boolean => {
    if (token.repositories && !token.repositories.includes(repository.fullName)) return false;
    const app = token.clientId === null ? undefined : apps.get(token.clientId);
    if (repository.private && app && !app.installedOn.has(repository.fullName)) return false;
    return !repository.private || repository.readers.has(token.login);
  };
  const describe = ({ fullName, private: hidden, pushedAt, writers }: HostedRepository, login: string) => ({
    full_name: fullName,
    private: hidden,
    default_branch: 'main',
    description: `The repository ${fullName}`,
    pushed_at: pushedAt,
    archived: false,
    fork: false,
    permissions: { pull: true, push: writers.has(login) },
  });

  // ---------------------------------------------------------------- Signing in to an App

  const authorize = (request: IncomingMessage, response: ServerResponse, query: URLSearchParams) => {
    const app = apps.get(query.get('client_id') ?? '');
    const redirectUri = query.get('redirect_uri') ?? '';
    if (app?.redirectUri !== redirectUri) {
      response.writeHead(400).end('The redirect_uri is not associated with this application.');
      return;
    }
    const asks = !query.has('login') && !query.has('deny');
    if (asks && request.headers.accept?.includes('text/html')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(signInPage(query));
      return;
    }
    const back = new URL(redirectUri);
    if (query.has('deny')) back.searchParams.set('error', 'access_denied');
    else {
      const code = issue('');
      const login = query.get('login') ?? 'somebody';
      const challenge = query.get('code_challenge_method') === 'S256' ? query.get('code_challenge') : null;
      codes.set(code, { login, clientId: app.clientId, challenge: challenge ?? '', redirectUri });
      back.searchParams.set('code', code);
    }
    back.searchParams.set('state', query.get('state') ?? '');
    back.searchParams.set('iss', `${fixture.url}/login/oauth`);
    response.writeHead(302, { location: back.href }).end();
  };

  const giveTokens = (response: ServerResponse, login: string, clientId: string) => {
    const accessToken = issue('ghu_');
    const refreshToken = issue('ghr_');
    const expiresAt = Date.now() + fixture.tokenSeconds * 1000;
    const app = apps.get(clientId);
    tokens.set(accessToken, {
      login,
      repositories: null,
      write: app?.contents === 'write',
      expiresAt,
      clientId,
      scoped: false,
      revoked: false,
    });
    refreshTokens.set(refreshToken, { login, clientId, used: false });
    json(response, 200, {
      access_token: accessToken,
      expires_in: fixture.tokenSeconds,
      refresh_token: refreshToken,
      refresh_token_expires_in: 15_897_600,
      scope: '',
      token_type: 'bearer',
    });
  };

  /** GitHub answers a refused request with status 200 too. */
  const exchange = (response: ServerResponse, form: URLSearchParams) => {
    const refuse = (error: string) => {
      json(response, 200, { error, error_description: 'refused' });
    };
    const app = apps.get(form.get('client_id') ?? '');
    if (app?.clientSecret !== form.get('client_secret')) {
      refuse('incorrect_client_credentials');
      return;
    }
    if (form.get('grant_type') === 'refresh_token') {
      fixture.counts.refreshes++;
      const known = refreshTokens.get(form.get('refresh_token') ?? '');
      if (fixture.faults.refreshError !== null) refuse(fixture.faults.refreshError);
      else if (known?.clientId !== app.clientId || known.used) refuse('bad_refresh_token');
      else {
        known.used = true;
        giveTokens(response, known.login, app.clientId);
      }
      return;
    }
    const code = codes.get(form.get('code') ?? '');
    codes.delete(form.get('code') ?? '');
    const challenge = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    const matches =
      code?.clientId === app.clientId &&
      code.redirectUri === form.get('redirect_uri') &&
      code.challenge === challenge;
    if (matches) giveTokens(response, code.login, app.clientId);
    else refuse('bad_verification_code');
  };

  /** What an App does with its own credentials. */
  const application = (
    request: IncomingMessage,
    response: ServerResponse,
    [clientId = '', ...what]: string[],
    body: string,
  ) => {
    const app = apps.get(clientId);
    const expected = Buffer.from(`${clientId}:${app?.clientSecret ?? ''}`).toString('base64');
    if (!app || request.headers.authorization !== `Basic ${expected}`) {
      json(response, 401, { message: 'Bad credentials' });
      return;
    }
    const input = JSON.parse(body) as {
      access_token: string;
      target?: string;
      repositories?: string[];
      permissions?: { contents?: string };
    };
    const token = tokenOf(input.access_token);
    if (token?.clientId !== clientId) {
      json(response, 404, { message: 'Not Found' });
      return;
    }
    if (request.method === 'DELETE' && what.join('/') === 'grant') {
      fixture.counts.grantsEnded++;
      endGrant(token.login, clientId);
      response.writeHead(204).end();
      return;
    }
    const names = (input.repositories ?? []).map((name) => find(`${input.target ?? ''}/${name}`));
    const granted = names.every(
      (found) => found && app.installedOn.has(found.fullName) && reaches(token, found),
    );
    const write = input.permissions?.contents === 'write';
    if (what.join('/') !== 'token/scoped' || !granted || (write && app.contents !== 'write')) {
      json(response, 422, { message: 'Validation Failed' });
      return;
    }
    fixture.counts.scopedTokens++;
    const value = issue('ghu_');
    tokens.set(value, {
      ...token,
      repositories: names.flatMap((found) => found?.fullName ?? []),
      write,
      scoped: true,
    });
    json(response, 200, { token: value, expires_at: new Date(token.expiresAt ?? 0).toISOString() });
  };
  const endGrant = (login: string, clientId: string) => {
    for (const token of tokens.values()) {
      if (token.login === login && token.clientId === clientId) token.revoked = true;
    }
    for (const token of refreshTokens.values()) {
      if (token.login === login && token.clientId === clientId) token.used = true;
    }
  };

  // ---------------------------------------------------------------- The REST API

  const branchesOf = (repository: HostedRepository) =>
    git(repository.directory, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.split(' ') as [string, string]);
  const commitOf = (repository: HostedRepository, branch: string) =>
    branchesOf(repository).find(([ref]) => ref === `refs/heads/${branch}`)?.[1];

  /** Opens one, or says why not: there is one already, or nothing to merge. */
  const openPullRequest = (
    repository: HostedRepository,
    input: Omit<HostedPullRequest, 'number' | 'state' | 'checks'>,
  ): HostedPullRequest | 'exists' | 'invalid' => {
    const { head, base: target } = input;
    const { pullRequests } = repository;
    if (
      pullRequests.some((other) => other.state === 'open' && other.head === head && other.base === target)
    ) {
      return 'exists';
    }
    if (!commitOf(repository, head) || !commitOf(repository, target)) return 'invalid';
    if (git(repository.directory, 'rev-list', '--count', `${target}..${head}`) === '0') return 'invalid';
    const opened: HostedPullRequest = {
      ...input,
      number: pullRequests.length + 1,
      state: 'open',
      checks: null,
    };
    pullRequests.push(opened);
    return opened;
  };

  /** Pull requests and what belongs to them, as GitHub answers. False for anything else. */
  /** Files of one commit, as `git ls-tree -r` lists them. */
  const treeOf = (repository: HostedRepository, at: string, recursive: boolean) =>
    gitText(repository, 'ls-tree', '-l', '-z', ...(recursive ? ['-r', '-t'] : []), at)
      .split('\0')
      .flatMap((line) => {
        const [, mode = '', type = '', sha = '', size = '', path = ''] =
          /^(\d+) (\w+) (\w+) +(\S+)\t([\s\S]+)$/.exec(line) ?? [];
        return path === '' ? [] : [{ mode, type, sha, path, ...(type === 'blob' && { size: Number(size) }) }];
      });
  const gitText = ({ directory }: HostedRepository, ...args: string[]): string => {
    const { status, stdout } = spawnSync('git', args, {
      cwd: directory,
      env: GIT_ENVIRONMENT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    return status === 0 ? stdout : '';
  };
  const blobOf = ({ directory }: HostedRepository, sha: string) => ({
    encoding: 'base64',
    content: spawnSync('git', ['cat-file', 'blob', sha], { cwd: directory, env: GIT_ENVIRONMENT })
      .stdout.toString('base64')
      // In lines, as both hosts write it.
      .replace(/.{60}/g, '$&\n'),
  });
  const zipOf = ({ directory, fullName }: HostedRepository, sha: string) =>
    spawnSync('git', ['archive', '--format=zip', `--prefix=${fullName.replaceAll('/', '-')}/`, sha], {
      cwd: directory,
      env: GIT_ENVIRONMENT,
      maxBuffer: 64 * 1024 * 1024,
    }).stdout;
  const zip = (response: ServerResponse, repository: HostedRepository, sha: string) => {
    response.writeHead(200, { 'content-type': 'application/zip' }).end(zipOf(repository, sha));
  };
  const resolve = (repository: HostedRepository, ref: string): string =>
    gitText(repository, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`).trim();

  /** What everybody can read, and what the token reaches, of the files of a repository. */
  const gitHubFiles = (response: ServerResponse, url: URL, path: string[], token: Token | undefined) => {
    const [root, owner = '', name = '', kind, what = '', id = '', ...rest] = path;
    const isCommit = kind === 'commits' && id === '';
    const isArchive = kind === 'zipball' && id === '';
    if (root !== 'repos' || !(isCommit || isArchive || (kind === 'git' && ['trees', 'blobs'].includes(what))))
      return false;
    const repository = find(`${owner}/${name}`);
    if (!repository || !(token ? reaches(token, repository) : !repository.private) || rest.length > 0) {
      json(response, 404, { message: 'Not Found' });
    } else if (isArchive) zip(response, repository, what);
    else if (isCommit) {
      const sha = resolve(repository, what);
      if (sha === '') json(response, 422, { message: 'No commit found for SHA' });
      else json(response, 200, { sha });
    } else if (what === 'blobs') json(response, 200, blobOf(repository, id));
    else {
      const tree = treeOf(repository, id, url.searchParams.has('recursive'));
      json(response, 200, { sha: id, tree, truncated: false });
    }
    return true;
  };

  const gitHubPulls = (
    request: IncomingMessage,
    response: ServerResponse,
    { url, path, body, token, repository }: ApiCall,
  ): boolean => {
    const [kind, id, detail] = path.slice(3);
    const show = (pull: HostedPullRequest) => ({
      number: pull.number,
      html_url: `${fixture.url}/${repository.fullName}/pull/${String(pull.number)}`,
      title: pull.title,
      state: pull.state === 'open' ? 'open' : 'closed',
      draft: pull.draft,
      merged_at: pull.state === 'merged' ? '2026-12-29T12:00:00Z' : null,
      head: { ref: pull.head, sha: commitOf(repository, pull.head) ?? '0'.repeat(40) },
      base: { ref: pull.base },
    });
    if (kind === 'commits') {
      const { checks } = repository.pullRequests.find((pull) => show(pull).head.sha === id) ?? {
        checks: null,
      };
      if (detail === 'status') json(response, 200, { state: 'pending', total_count: 0 });
      else {
        const run =
          checks === 'pending'
            ? { status: 'in_progress', conclusion: null }
            : { status: 'completed', conclusion: checks === 'passing' ? 'success' : 'failure' };
        json(response, 200, { check_runs: checks === null ? [] : [run] });
      }
      return true;
    }
    if (kind !== 'pulls') return false;
    /** GitHub names the permission in a header. */
    const refuse = (level: string) => {
      const headers = { 'x-accepted-github-permissions': `pull_requests=${level}` };
      json(response, 403, { message: 'Resource not accessible by personal access token' }, headers);
    };
    if (request.method !== 'POST' && repository.private && token.pullRequests === false) {
      refuse('read');
      return true;
    }
    if (request.method === 'POST') {
      const app = token.clientId === null ? undefined : apps.get(token.clientId);
      const may = token.pullRequests ?? app?.pullRequests ?? token.write;
      if (!may || !repository.writers.has(token.login)) {
        refuse('write');
        return true;
      }
      const input = JSON.parse(body) as HostedPullRequest;
      const { title, body: text, head, base: target, draft } = input;
      const opened = openPullRequest(repository, {
        title,
        body: text,
        head,
        base: target,
        draft,
        author: token.login,
      });
      if (typeof opened === 'string') json(response, 422, { message: 'Validation Failed' });
      else json(response, 201, show(opened));
      return true;
    }
    if (id !== undefined) {
      const found = repository.pullRequests.find(({ number }) => String(number) === id);
      if (found) json(response, 200, show(found));
      else json(response, 404, { message: 'Not Found' });
      return true;
    }
    const [, head] = (url.searchParams.get('head') ?? '').split(/:(.*)/s);
    const items = repository.pullRequests.filter(
      (pull) => pull.state === 'open' && pull.head === head && pull.base === url.searchParams.get('base'),
    );
    json(response, 200, items.map(show));
    return true;
  };

  /** The few calls of GitLab's API, about the same people and repositories. */
  const gitLabApi = (request: IncomingMessage, response: ServerResponse, url: URL, body: string) => {
    fixture.counts.apiCalls++;
    const path = url.pathname.slice('/api/v4/'.length).split('/').map(decodeURIComponent);
    const value = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    const token = tokenOf(value);
    const missing = () => {
      json(response, 404, { message: '404 Not Found' });
    };
    const page = Number(url.searchParams.get('page') ?? 1);
    const size = Number(url.searchParams.get('per_page') ?? 20);
    const list = (items: unknown[]) => {
      const next = items.length > page * size ? String(page + 1) : '';
      json(response, 200, items.slice((page - 1) * size, page * size), { 'x-next-page': next });
    };
    const [, fullName = '', area, what, object = ''] = path;
    if (area === 'repository' && what !== 'branches' && (token || value === undefined)) {
      const repository = find(fullName);
      const sha = repository && what === 'commits' ? resolve(repository, object) : '';
      if (!repository || !(token ? reaches(token, repository) : !repository.private)) missing();
      else if (what === 'blobs') json(response, 200, blobOf(repository, object));
      else if (what === 'commits' && sha !== '') json(response, 200, { id: sha });
      else if (what === 'archive.zip') zip(response, repository, url.searchParams.get('sha') ?? '');
      else if (what === 'tree') {
        const below = url.searchParams.get('path') ?? '';
        const entries = treeOf(repository, url.searchParams.get('ref') ?? '', true)
          .filter((entry) => below === '' || entry.path.startsWith(`${below}/`))
          .map(({ sha: blob, type, path: at, mode }) => ({ id: blob, type, path: at, mode }));
        list(entries);
      } else missing();
      return;
    }
    if (!token) {
      json(response, 401, { message: '401 Unauthorized' });
      return;
    }
    const project = (repository: HostedRepository) => ({
      path_with_namespace: repository.fullName,
      visibility: repository.private ? 'private' : 'public',
      default_branch: 'main',
      description: `The repository ${repository.fullName}`,
      last_activity_at: repository.pushedAt,
    });
    const where = path.join('/');
    if (where === 'user') {
      const { id, login, name } = person(token.login);
      json(response, 200, { id, username: login, name });
      return;
    }
    if (where === 'personal_access_tokens/self') {
      const end = token.expiresAt === null ? null : new Date(token.expiresAt).toISOString().slice(0, 10);
      json(response, 200, { expires_at: end });
      return;
    }
    if (where === 'projects') {
      const mine = [...repositories.values()].filter(({ readers }) => readers.has(token.login));
      list(mine.map(project));
      return;
    }
    const repository = path[0] === 'projects' ? find(path[1] ?? '') : undefined;
    if (!repository || !reaches(token, repository)) {
      missing();
      return;
    }
    const show = (pull: HostedPullRequest) => ({
      iid: pull.number,
      web_url: `${fixture.url}/${repository.fullName}/-/merge_requests/${String(pull.number)}`,
      title: pull.title,
      state: pull.state === 'open' ? 'opened' : pull.state,
      draft: pull.draft,
      source_branch: pull.head,
      target_branch: pull.base,
      head_pipeline:
        pull.checks === null
          ? null
          : { status: { pending: 'running', passing: 'success', failing: 'failed' }[pull.checks] },
    });
    const [, , kind, id] = path;
    if (kind === undefined) json(response, 200, project(repository));
    else if (kind === 'repository' && id === 'branches') {
      const start = (url.searchParams.get('search') ?? '').replace(/^\^/, '');
      const names = branchesOf(repository).map(
        ([ref, sha]) => [ref.slice('refs/heads/'.length), sha] as const,
      );
      list(names.flatMap(([name, sha]) => (name.startsWith(start) ? [{ name, commit: { id: sha } }] : [])));
    } else if (kind === 'merge_requests' && request.method === 'POST') {
      if (!token.write || !repository.writers.has(token.login)) {
        json(response, 403, { message: '403 Forbidden' });
        return;
      }
      const input = JSON.parse(body) as Record<
        'source_branch' | 'target_branch' | 'title' | 'description',
        string
      >;
      const opened = openPullRequest(repository, {
        title: input.title,
        body: input.description,
        head: input.source_branch,
        base: input.target_branch,
        draft: input.title.startsWith('Draft: '),
        author: token.login,
      });
      if (typeof opened !== 'string') json(response, 201, show(opened));
      else json(response, opened === 'exists' ? 409 : 400, { message: ['refused'] });
    } else if (kind === 'merge_requests' && id !== undefined) {
      const found = repository.pullRequests.find(({ number }) => String(number) === id);
      if (found) json(response, 200, show(found));
      else missing();
    } else if (kind === 'merge_requests') {
      const wanted = (pull: HostedPullRequest) =>
        pull.state === 'open' &&
        pull.head === url.searchParams.get('source_branch') &&
        pull.base === url.searchParams.get('target_branch');
      list(repository.pullRequests.filter(wanted).map(show));
    } else missing();
  };

  const api = (request: IncomingMessage, response: ServerResponse, url: URL, body: string) => {
    fixture.counts.apiCalls++;
    const path = url.pathname.slice('/api/v3/'.length).split('/').map(decodeURIComponent);
    if (path[0] === 'applications') {
      application(request, response, path.slice(1), body);
      return;
    }
    const value = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    const token = tokenOf(value);
    if ((token || value === undefined) && gitHubFiles(response, url, path, token)) return;
    if (!token) {
      json(response, 401, { message: 'Bad credentials' });
      return;
    }
    const page = Number(url.searchParams.get('page') ?? 1);
    const size = Number(url.searchParams.get('per_page') ?? 30);
    const cut = <T>(items: T[]) => items.slice((page - 1) * size, page * size);
    /** The header with which GitHub says that there are more pages. */
    const link = (total: number) => {
      const last = Math.ceil(total / size);
      const at = (number: number) => {
        const other = new URL(url);
        other.searchParams.set('page', String(number));
        return other.href;
      };
      return page < last
        ? {
            link: `<${at(page + 1)}>; rel="next", <${at(last)}>; rel="last"`,
          }
        : {};
    };
    const mine = [...repositories.values()].filter(
      (repository) => reaches(token, repository) && repository.readers.has(token.login),
    );
    const where = path.join('/');
    if (where === 'user') {
      const headers = {
        ...(token.expiresAt !== null && {
          'github-authentication-token-expiration': dateText(token.expiresAt),
        }),
        ...(token.scopes && { 'x-oauth-scopes': token.scopes.join(', ') }),
      };
      json(response, 200, person(token.login), headers);
    } else if (where === 'user/repos') {
      json(
        response,
        200,
        cut(mine).map((repository) => describe(repository, token.login)),
        link(mine.length),
      );
    } else if (where === 'user/installations') {
      const app = apps.get(token.clientId ?? '');
      const permissions = {
        contents: app?.contents ?? 'read',
        pull_requests: app?.pullRequests ? 'write' : 'read',
      };
      json(response, 200, { installations: app ? [{ id: 1, suspended_at: null, permissions }] : [] });
    } else if (where === 'user/installations/1/repositories') {
      const installed = mine.filter(({ fullName }) =>
        apps.get(token.clientId ?? '')?.installedOn.has(fullName),
      );
      json(response, 200, {
        total_count: installed.length,
        repositories: cut(installed).map((repository) => describe(repository, token.login)),
      });
    } else if (path[0] === 'repos') {
      const asked = `${path[1] ?? ''}/${path[2] ?? ''}`;
      const now = renamed.get(asked.toLowerCase());
      if (now !== undefined) {
        const rest = path.slice(3).map((part) => `/${encodeURIComponent(part)}`);
        const location = `${fixture.apiUrl}/repos/${now}${rest.join('')}${url.search}`;
        json(response, request.method === 'GET' ? 301 : 307, { message: 'Moved Permanently' }, { location });
        return;
      }
      const repository = find(asked);
      if (!repository || !reaches(token, repository)) {
        json(response, 404, { message: 'Not Found' });
        return;
      }
      if (gitHubPulls(request, response, { url, path, body, token, repository })) return;
      const branches = branchesOf(repository);
      if (path.length === 3) json(response, 200, describe(repository, token.login));
      else if (path[3] === 'branches') {
        const items = branches.map(([ref, sha]) => ({
          name: ref.slice('refs/heads/'.length),
          commit: { sha },
        }));
        json(response, 200, cut(items), link(items.length));
      } else {
        const prefix = `refs/${path.slice(5).join('/')}`;
        const items = branches.filter(([ref]) => ref.startsWith(prefix));
        json(
          response,
          200,
          items.map(([ref, sha]) => ({ ref, object: { sha } })),
        );
      }
    } else json(response, 404, { message: 'Not Found' });
  };
  /** As GitHub writes it. */
  const dateText = (at: number) => `${new Date(at).toISOString().slice(0, 19).replace('T', ' ')} UTC`;

  // ---------------------------------------------------------------- Git over HTTP

  const serveGit = async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> => {
    const [, fullName = '', action = ''] =
      /^\/([^/]+(?:\/[^/]+?)+?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(
        url.pathname,
      ) ?? [];
    const now = renamed.get(fullName.toLowerCase());
    if (now !== undefined) {
      response.writeHead(301, { location: `${fixture.url}/${now}.git/${action}${url.search}` }).end();
      return;
    }
    const service = action === 'info/refs' ? (url.searchParams.get('service') ?? '') : action;
    const repository = find(fullName);
    if (!['git-upload-pack', 'git-receive-pack'].includes(service)) {
      response.writeHead(404).end();
      return;
    }
    const basic = /^Basic (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    const password = basic && Buffer.from(basic, 'base64').toString().split(':').slice(1).join(':');
    const token = tokenOf(password);
    fixture.gitRequests.push(`${token?.login ?? 'anonymous'} ${service} ${fullName}`);
    const writes = service === 'git-receive-pack';
    // Without a sign-in nobody is told whether a private repository exists.
    if ((basic && !token) || (!token && (!repository || repository.private || writes))) {
      response.writeHead(401, { 'www-authenticate': 'Basic realm="GitHub"' });
      response.end('Invalid username or token.');
      return;
    }
    if (!repository || (token && !reaches(token, repository))) {
      response.writeHead(404).end('Repository not found.');
      return;
    }
    if (writes && !(token?.write && repository.writers.has(token.login))) {
      response.writeHead(403).end('Permission denied.');
      return;
    }
    const program = service.slice('git-'.length);
    const advertise = action === 'info/refs';
    const kind = advertise ? 'advertisement' : 'result';
    response.writeHead(200, {
      'content-type': `application/x-${service}-${kind}`,
      'cache-control': 'no-cache',
    });
    if (advertise) {
      const line = `# service=${service}\n`;
      response.write(`${(line.length + 4).toString(16).padStart(4, '0')}${line}0000`);
    }
    const version = request.headers['git-protocol'];
    const child = spawn(
      'git',
      [program, '--stateless-rpc', ...(advertise ? ['--advertise-refs'] : []), repository.directory],
      {
        env: { ...GIT_ENVIRONMENT, ...(typeof version === 'string' && { GIT_PROTOCOL: version }) },
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    );
    child.stdin.on('error', () => undefined);
    const input = request.headers['content-encoding'] === 'gzip' ? request.pipe(createGunzip()) : request;
    if (advertise) child.stdin.end();
    else input.pipe(child.stdin);
    child.stdout.pipe(response);
    await once(child, 'close');
    if (writes && !advertise) repository.pushedAt = new Date().toISOString();
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', base);
    const { status, rateLimited } = fixture.faults;
    if (url.pathname === '/healthz') {
      json(response, 200, { status: 'ok' });
      return;
    }
    const signsIn = url.pathname.startsWith('/login/');
    if (status !== null && !signsIn) {
      response.writeHead(status).end();
      return;
    }
    if (rateLimited && !signsIn) {
      json(response, 403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' });
      return;
    }
    if (!signsIn && !/^\/api\/v[34]\//.test(url.pathname)) {
      await serveGit(request, response, url);
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString();
    if (url.pathname === '/login/oauth/authorize') authorize(request, response, url.searchParams);
    else if (url.pathname === '/login/oauth/access_token') exchange(response, new URLSearchParams(body));
    else if (signsIn) response.writeHead(404).end();
    else if (url.pathname.startsWith('/api/v4/')) gitLabApi(request, response, url, body);
    else api(request, response, url, body);
  };

  const server = createServer((request, response) => {
    open.add(response);
    response.on('close', () => open.delete(response));
    handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  server.listen(port, host);
  await once(server, 'listening');
  const base = publicUrl ?? `http://${host}:${String((server.address() as AddressInfo).port)}`;

  const setAccess: GitHostFixture['setAccess'] = (fullName, login, access) => {
    const repository = find(fullName);
    if (!repository) throw new Error(`no repository ${fullName}`);
    person(login);
    repository.readers.delete(login);
    repository.writers.delete(login);
    if (access !== 'none') repository.readers.add(login);
    if (access === 'write') repository.writers.add(login);
  };
  const fixture: GitHostFixture = {
    url: base,
    apiUrl: `${base}/api/v3`,
    faults: { refreshError: null, status: null, rateLimited: false },
    counts: { refreshes: 0, scopedTokens: 0, grantsEnded: 0, apiCalls: 0 },
    gitRequests: [],
    issued: [],
    tokenSeconds: 28_800,
    addPerson: (login, name) => {
      person(login).name = name ?? null;
    },
    addRepository: async ({ fullName, files = {}, branches = [], readers = [], writers = [], ...input }) => {
      const work = join(root, 'work', fullName);
      const directory = join(root, 'bare', `${fullName}.git`);
      await mkdir(work, { recursive: true });
      git(work, 'init', '--quiet', '--initial-branch=main');
      for (const [path, content] of Object.entries({ 'README.md': `# ${fullName}\n`, ...files })) {
        await mkdir(dirname(join(work, path)), { recursive: true });
        await writeFile(join(work, path), content, { mode: content.startsWith('#!') ? 0o755 : 0o644 });
      }
      git(work, 'add', '--all');
      git(work, 'commit', '--quiet', '--message', 'Initial commit');
      for (const branch of branches) {
        git(work, 'checkout', '--quiet', '-b', branch, 'main');
        await writeFile(join(work, 'BRANCH'), `${branch}\n`);
        git(work, 'add', '--all');
        git(work, 'commit', '--quiet', '--message', `Start ${branch}`);
      }
      git(work, 'checkout', '--quiet', 'main');
      git(root, 'clone', '--quiet', '--bare', work, directory);
      // As GitHub has it: blobs can be left out, and commits be asked for by their hash.
      git(directory, 'config', 'uploadpack.allowFilter', 'true');
      git(directory, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
      git(directory, 'config', 'http.receivepack', 'true');
      repositories.set(fullName.toLowerCase(), {
        fullName,
        private: input.private ?? false,
        directory,
        pushedAt: new Date().toISOString(),
        readers: new Set(),
        writers: new Set(),
        pullRequests: [],
      });
      for (const login of readers) setAccess(fullName, login, 'read');
      for (const login of writers) setAccess(fullName, login, 'write');
    },
    addManyRepositories: (count, reader) => {
      for (let number = 1; number <= count; number++) {
        const fullName = `many/repository-${String(number)}`;
        repositories.set(fullName, {
          fullName,
          private: true,
          directory: '/nonexistent',
          pushedAt: '2026-01-01T00:00:00Z',
          readers: new Set([reader]),
          writers: new Set(),
          pullRequests: [],
        });
      }
    },
    setAccess,
    addApp: ({ installedOn, contents = 'write', pullRequests = true, ...app }) => {
      apps.set(app.clientId, { ...app, contents, pullRequests, installedOn: new Set(installedOn) });
      fixture.issued.push(app.clientSecret);
    },
    addGitLabToken: ({ login, write = true, expiresAt }) => {
      person(login);
      const value = issue('glpat-');
      tokens.set(value, {
        login,
        repositories: null,
        write,
        expiresAt: expiresAt?.getTime() ?? null,
        clientId: null,
        scoped: false,
        revoked: false,
      });
      return value;
    },
    pullRequests: (fullName) => find(fullName)?.pullRequests ?? [],
    changePullRequest: (fullName, number, change) => {
      const found = find(fullName)?.pullRequests.find((pull) => pull.number === number);
      if (!found) throw new Error(`no pull request ${String(number)} in ${fullName}`);
      Object.assign(found, change);
    },
    addClassicToken: ({ login, scopes = ['repo'] }) => {
      person(login);
      const value = issue('ghp_');
      tokens.set(value, {
        login,
        repositories: null,
        write: scopes.includes('repo'),
        scopes,
        expiresAt: null,
        clientId: null,
        scoped: false,
        revoked: false,
      });
      return value;
    },
    renameRepository: (from, to) => {
      const repository = find(from);
      if (!repository) throw new Error(`no repository ${from}`);
      repositories.delete(from.toLowerCase());
      repository.fullName = to;
      repositories.set(to.toLowerCase(), repository);
      renamed.set(from.toLowerCase(), to);
    },
    addPersonalToken: ({ login, repositories: only, write = true, pullRequests = write, expiresAt }) => {
      person(login);
      const value = issue('github_pat_');
      tokens.set(value, {
        login,
        repositories: only ?? null,
        write,
        pullRequests,
        expiresAt: expiresAt?.getTime() ?? null,
        clientId: null,
        scoped: false,
        revoked: false,
      });
      return value;
    },
    expireTokens: (login) => {
      for (const token of tokens.values())
        if (login === undefined || token.login === login) token.revoked = true;
    },
    endGrants: () => {
      for (const { login, clientId } of refreshTokens.values()) endGrant(login, clientId);
    },
    commit: async (fullName, files) => {
      const work = join(root, 'work', fullName);
      git(work, 'checkout', '--quiet', 'main');
      for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(join(work, path)), { recursive: true });
        await writeFile(join(work, path), content, { mode: content.startsWith('#!') ? 0o755 : 0o644 });
      }
      git(work, 'add', '--all');
      git(work, 'commit', '--quiet', '--message', 'Another commit');
      git(work, 'push', '--quiet', join(root, 'bare', `${fullName}.git`), 'main');
    },
    git: (fullName, ...args) => {
      const repository = find(fullName);
      if (!repository) throw new Error(`no repository ${fullName}`);
      return git(repository.directory, ...args);
    },
    close: async () => {
      for (const response of open) response.destroy();
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
      await rm(root, { recursive: true, force: true });
    },
  };
  return fixture;
}
