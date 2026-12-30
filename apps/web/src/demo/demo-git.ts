import {
  ConnectGitToken,
  type GitAccountView,
  type GitAppView,
  type GitHostView,
  type GitRepository,
  PutGitApp,
  ResolveGitAddress,
  type SessionRepository,
  type SessionRepositoryInput,
} from '@yoke/contracts';
import { nameOfAddress } from '../features/git/repositories.ts';
import { demoId, personOf, timestamps, USER_ID } from './demo-data.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const HOST = 'https://github.com';

export const GIT_ACCOUNT_IDS = { app: demoId('030', 1), token: demoId('030', 2) } as const;

export const gitHost = (change: Partial<GitHostView> = {}): GitHostView => ({
  host: 'github',
  name: 'GitHub',
  webUrl: HOST,
  enabled: true,
  appSupported: true,
  appAvailable: true,
  installUrl: `${HOST}/apps/yoke-example/installations/new`,
  personalTokensAllowed: true,
  newTokenUrl: `${HOST}/settings/personal-access-tokens/new`,
  publicUrlsAllowed: true,
  allowedOwners: [],
  ...change,
});

export const gitApp = (now: number, change: Partial<GitAppView> = {}): GitAppView => ({
  host: 'github',
  callbackUrl: `${location.origin}/oauth/git/callback`,
  app: { slug: 'yoke-example', clientId: 'Iv23synthetic', updatedAt: timestamps(now)(-9 * DAY) },
  installationHasApp: false,
  ...change,
});

export const gitAccount = (now: number, change: Partial<GitAccountView> = {}): GitAccountView => ({
  id: GIT_ACCOUNT_IDS.app,
  host: 'github',
  auth: 'app',
  login: 'octo-example',
  displayName: 'Octo Example',
  status: 'connected',
  expiresAt: timestamps(now)(180 * DAY),
  user: personOf(USER_ID),
  createdAt: timestamps(now)(-3 * DAY),
  ...change,
});

export const gitRepositories = (now: number): GitRepository[] => {
  const at = timestamps(now);
  return [
    ['acme/web', true, 'The website and its shop'],
    ['acme/api', true, null],
    ['octo-example/notes', false, 'Notes about everything'],
  ].map(([fullName, isPrivate, description], index) => ({
    fullName: String(fullName),
    private: isPrivate === true,
    defaultBranch: 'main',
    description: description === null ? null : String(description),
    pushedAt: at(-(index + 1) * 5 * HOUR),
    archived: false,
    fork: false,
    canPush: isPrivate === true,
  }));
};

const json = (body: unknown, status = 200) => Response.json(body, { status });
const COMMIT = '5f1c0de0123456789abcdef0123456789abcdef0';

/** Git accounts of the demo. Connecting gives the example account, without leaving the page. */
export function createDemoGit(now: number) {
  let accounts = [gitAccount(now)];
  let app = gitApp(now).app;
  const connect = (account: GitAccountView) => {
    accounts = [account, ...accounts.filter(({ id }) => id !== account.id)];
    return account;
  };

  /** `null` for a resource that is not about git. */
  function route(method: string, path: string[], url: URL, body: unknown): Response | null {
    const [resource, kind, id, action] = path;
    if (resource !== 'git') return null;
    const query = url.searchParams.get('query') ?? '';
    if (kind === 'hosts') return json({ items: [gitHost()], nextCursor: null });
    if (kind === 'apps') {
      if (method === 'PUT') {
        const { slug, clientId } = PutGitApp.parse(body);
        app = { slug, clientId, updatedAt: new Date().toISOString() };
      }
      if (method === 'DELETE') app = null;
      return json(gitApp(now, { app }));
    }
    if (kind === 'resolve') {
      const { address } = ResolveGitAddress.parse(body);
      const name = nameOfAddress(address).split('/').slice(0, 2).join('/');
      const repository = gitRepositories(now).find(({ fullName }) => fullName === name);
      if (!repository) {
        const error = { code: 'git_host_failed', message: 'not found', details: { reason: 'no_access' } };
        return json({ error: { ...error, requestId: 'demo' } }, 502);
      }
      const accountId = repository.private ? (accounts[0]?.id ?? null) : null;
      return json({ host: 'github', repository, accountId, ref: null });
    }
    if (action === 'check') {
      const account = accounts.find((one) => one.id === id);
      return json({
        account,
        repository: 'acme/web',
        missing: account?.auth === 'token' ? ['Pull requests: Read and write'] : [],
        repositories: { total: 3, private: 2, truncated: false },
      });
    }
    if (action === 'repositories') {
      const items = gitRepositories(now).filter(({ fullName }) => fullName.includes(query));
      return json({ items, nextCursor: null, truncated: false });
    }
    if (action === 'branches') {
      const items = ['main', 'checkout-redesign', 'release/2.4']
        .filter((name) => name.startsWith(query))
        .map((name) => ({ name, commit: COMMIT }));
      return json({ items, nextCursor: null });
    }
    if (id === 'oauth') {
      const authorizationUrl = `${location.origin}/demo/git`;
      return json({ authorizationUrl, expiresAt: timestamps(now)(HOUR) });
    }
    if (method === 'POST') {
      ConnectGitToken.parse(body);
      return json(
        connect(
          gitAccount(now, {
            id: GIT_ACCOUNT_IDS.token,
            auth: 'token',
            login: 'octo-token',
            expiresAt: timestamps(now)(30 * DAY),
          }),
        ),
        201,
      );
    }
    if (method === 'DELETE') {
      accounts = accounts.filter((account) => account.id !== id);
      return json({});
    }
    return json({ items: accounts, nextCursor: null });
  }

  const repositoryOf = ({
    host,
    fullName,
    url,
    accountId,
    ref,
  }: SessionRepositoryInput): SessionRepository => {
    const name = fullName ?? nameOfAddress(url ?? '');
    return {
      id: crypto.randomUUID(),
      host,
      fullName: name,
      url: `${HOST}/${name}`,
      accountId: accountId ?? null,
      requestedRef: ref ?? null,
      branch: ref ?? 'main',
      commit: COMMIT,
      directory: name.split('/').at(-1) ?? name,
      status: 'ready',
      problem: null,
      baseBranch: ref ?? 'main',
    };
  };
  /** Whether the address was the one for connecting. */
  function finishConnect(address: string): boolean {
    if (new URL(address).pathname !== '/demo/git') return false;
    connect(gitAccount(now));
    const org = location.pathname.split('/')[2] ?? '';
    history.pushState(null, '', `/o/${org}/settings/git?connect=success`);
    return true;
  }
  return { route, repositoryOf, finishConnect };
}
