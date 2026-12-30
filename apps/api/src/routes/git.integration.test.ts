import type {
  CreatedApiToken,
  CreatedWebhookEndpoint,
  ErrorEnvelope,
  GitAccountCheck,
  GitAccountView,
  GitAppView,
  GitBranch,
  GitConnectStart,
  GitHostView,
  GitRepositoryList,
  ResolvedGitAddress,
  Session,
} from '@yoke/contracts';
import { type GitHostFixture, startGitHostFixture } from '@yoke/testing/git-host';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const ORG = '/api/v1/orgs/acme';
const CALLBACK = 'http://127.0.0.1:5173/oauth/git/callback';
const APP = { slug: 'yoke-acme', clientId: 'Iv1.acme', clientSecret: 'synthetic-git-app-secret' };

let host: GitHostFixture;
let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let other: TestBrowser;
let viewer: TestBrowser;

beforeAll(async () => {
  host = await startGitHostFixture();
  host.addPerson('ada', 'Ada L.');
  host.addApp({ ...APP, redirectUri: CALLBACK, installedOn: ['acme/web', 'acme/api'] });
  host.addApp({
    slug: 'yoke-all',
    clientId: 'Iv1.all',
    clientSecret: 'synthetic-git-installation-secret',
    redirectUri: CALLBACK,
    installedOn: ['acme/web'],
  });
  for (const fullName of ['acme/web', 'acme/api', 'globex/site']) {
    await host.addRepository({
      fullName,
      private: true,
      branches: ['feature/a', 'feature/b'],
      writers: ['ada'],
    });
  }
  api = await startTestApi({
    env: {
      YOKE_GITHUB_URL: host.url,
      YOKE_GITHUB_APP_SLUG: 'yoke-all',
      YOKE_GITHUB_APP_CLIENT_ID: 'Iv1.all',
      YOKE_GITHUB_APP_CLIENT_SECRET: 'synthetic-git-installation-secret',
    },
  });
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  other = await api.browser('member2@example.test');
  viewer = await api.browser('viewer@example.test');
});
afterAll(async () => {
  await api.close();
  await host.close();
});
beforeEach(async () => {
  for (const browser of [admin, member, other]) {
    for (const { id } of await accountsOf(browser)) await browser.call('DELETE', `${ORG}/git/accounts/${id}`);
  }
});

const accountsOf = async (browser: TestBrowser, query = '') =>
  (await browser.get<{ items: GitAccountView[] }>(`${ORG}/git/accounts${query}`)).body.items;
const error = ({ status, body }: { status: number; body: unknown }) => {
  const { code, details } = (body as ErrorEnvelope).error;
  return [status, code, (details as { reason?: string } | undefined)?.reason];
};
const setting = async (key: string, value: unknown) => {
  const change = { scope: 'organization', changes: [{ key, value }] };
  const answer = await admin.call('PUT', `${ORG}/settings`, change);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
};

/** Goes to the host and comes back, as a browser would. */
async function connect(
  browser: TestBrowser,
  { as = 'ada', returning = browser, deny = false } = {},
): Promise<string> {
  const start = await browser.post<GitConnectStart>(`${ORG}/git/accounts/oauth/start`, {});
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const address = `${start.body.authorizationUrl}&${deny ? 'deny=1' : `login=${as}`}`;
  const sent = await fetch(address, { redirect: 'manual' });
  const back = new URL(sent.headers.get('location') ?? '');
  expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
  const answer = await returning.fetch('GET', `${back.pathname}${back.search}`);
  return answer.headers.get('location') ?? '';
}
const pasted = (browser: TestBrowser, token: string) =>
  browser.post<GitAccountView>(`${ORG}/git/accounts`, { token });
const SUCCESS = '/o/acme/settings/git?connect=success';

/** Nothing that the host ever gave out is anywhere it can be read. */
async function expectNoTokens() {
  const tables = ['git_accounts', 'git_apps', 'git_oauth_states', 'audit_log', 'secrets'] as const;
  const stored = await Promise.all(
    tables.map((table) => api.db.owner.selectFrom(table).selectAll().execute()),
  );
  const text = [JSON.stringify(stored), ...api.logs].join('\n');
  for (const value of host.issued) expect(text.includes(value)).toBe(false);
}

describe('connecting an account', () => {
  it('goes through the App, and lists what the App and the person reach', async () => {
    expect(await connect(member)).toBe(SUCCESS);
    const [account, ...more] = await accountsOf(member);
    expect(more).toEqual([]);
    expect(account).toMatchObject({
      host: 'github',
      auth: 'app',
      login: 'ada',
      displayName: 'Ada L.',
      status: 'connected',
    });
    // Half a year, when it is not used.
    expect(Date.parse(account?.expiresAt ?? '')).toBeGreaterThan(Date.now() + 100 * 86_400_000);
    const list = await member.get<GitRepositoryList>(`${ORG}/git/accounts/${account?.id ?? ''}/repositories`);
    // The App of the installation is only on this one.
    expect(list.body.items.map(({ fullName }) => fullName)).toEqual(['acme/web']);
    await expectNoTokens();
  });

  it('works once, in time, and only for the person who started', async () => {
    expect(await connect(member, { returning: other })).toBe('/?connect=failed&reason=wrong_user');
    expect(await connect(member, { deny: true })).toBe(
      '/o/acme/settings/git?connect=denied&reason=access_denied',
    );
    const start = await member.post<GitConnectStart>(`${ORG}/git/accounts/oauth/start`, {});
    const state = new URL(start.body.authorizationUrl).searchParams.get('state') ?? '';
    api.clock.advance(601);
    const back = `/oauth/git/callback?code=x&state=${state}`;
    const late = await member.fetch('GET', back);
    expect(late.headers.get('location')).toBe('/o/acme/settings/git?connect=failed&reason=expired');
    const again = await member.fetch('GET', back);
    expect(again.headers.get('location')).toBe('/?connect=failed&reason=expired');
    expect(await accountsOf(member)).toEqual([]);
    expect(await accountsOf(other)).toEqual([]);
  });

  it('says what a token lacks, by its name at the host, and takes another in its place', async () => {
    const only = { login: 'ada', repositories: ['acme/web'] };
    const { body: account } = await pasted(member, host.addPersonalToken({ ...only, pullRequests: false }));
    const check = () => member.post<GitAccountCheck>(`${ORG}/git/accounts/${account.id}/check`, {});
    expect((await check()).body).toMatchObject({
      account: { id: account.id, status: 'connected' },
      repository: 'acme/web',
      missing: ['Pull requests: Read and write'],
      repositories: { total: 1, private: 1, truncated: false },
    });
    // The same person, so sessions with this account go on with the new token.
    const replaced = await pasted(member, host.addPersonalToken(only));
    expect(replaced.body.id).toBe(account.id);
    expect((await check()).body.missing).toEqual([]);
    const strangers = await other.post(`${ORG}/git/accounts/${account.id}/check`, {});
    expect(strangers.status).toBe(404);
  });

  it('finds a repository by anything that somebody pastes', async () => {
    await host.addRepository({ fullName: 'octo/open', branches: ['fix/this'] });
    const resolve = (address: string, more = {}) =>
      member.post<ResolvedGitAddress>(`${ORG}/git/resolve`, { address, ...more });
    const site = new URL(host.url).host;
    // Without an account: what anybody may read.
    expect((await resolve(`${host.url}/octo/open/tree/fix/this/src`)).body).toMatchObject({
      repository: { fullName: 'octo/open', private: false, defaultBranch: 'main' },
      accountId: null,
      ref: 'fix/this',
    });
    expect(error(await resolve('acme/web'))).toEqual([422, 'git_host_failed', 'no_access']);
    expect(error(await resolve('https://example.test/acme/web'))).toEqual([
      422,
      'git_host_failed',
      'address_unknown',
    ]);
    const { body: account } = await pasted(member, host.addPersonalToken({ login: 'ada' }));
    for (const address of [
      'acme/web',
      `${host.url}/acme/web.git`,
      `${site}/acme/web`,
      `git@${new URL(host.url).hostname}:acme/web.git`,
    ]) {
      expect((await resolve(address)).body, address).toMatchObject({
        host: 'github',
        repository: { fullName: 'acme/web', private: true },
        accountId: account.id,
        ref: null,
      });
    }
    expect((await resolve(`${host.url}/acme/web/blob/feature/a/README.md`)).body.ref).toBe('feature/a');
    await setting('git.allowedOwners', ['github/globex']);
    expect(error(await resolve('acme/web'))[1]).toBe('not_allowed_by_policy');
    await setting('git.allowedOwners', []);
  });

  it('takes a fine-grained personal token after trying it', async () => {
    const expiresAt = new Date(Date.now() + 30 * 86_400_000);
    const token = host.addPersonalToken({ login: 'ada', repositories: ['globex/site'], expiresAt });
    const { status, body } = await pasted(member, token);
    expect(status).toBe(201);
    expect(body).toMatchObject({ auth: 'token', login: 'ada', status: 'connected' });
    expect(JSON.stringify(body)).not.toContain(token);
    // GitHub tells the second only.
    expect(Math.abs(Date.parse(body.expiresAt ?? '') - expiresAt.getTime())).toBeLessThan(1_000);

    expect(error(await pasted(member, 'gho_tokenOfAnotherKind'))).toEqual([
      422,
      'git_host_failed',
      'token_kind',
    ]);
    expect(error(await pasted(member, 'github_pat_nobodyHasThis'))).toEqual([
      422,
      'git_host_failed',
      'token_refused',
    ]);
    host.faults.status = 503;
    expect(error(await pasted(member, token))).toEqual([422, 'git_host_failed', 'unreachable']);
    host.faults.status = null;
    await expectNoTokens();
    expect(api.logs.join('')).not.toContain('github_pat_nobodyHasThis');
  });

  it('replaces the account of the same person at the host, and ends what the App had', async () => {
    await connect(member);
    const [before] = await accountsOf(member);
    const ended = host.counts.grantsEnded;
    // Through the App again: the authorization at the host is the same one, so it must stay.
    expect(await connect(member)).toBe(SUCCESS);
    expect(host.counts.grantsEnded).toBe(ended);
    await pasted(member, host.addPersonalToken({ login: 'ada' }));
    expect(host.counts.grantsEnded).toBe(ended + 1);
    expect(await accountsOf(member)).toMatchObject([{ id: before?.id, auth: 'token' }]);
  });

  it('is undone by disconnecting, here and at the host', async () => {
    await connect(member);
    const [account] = await accountsOf(member);
    const ended = host.counts.grantsEnded;
    expect((await member.call('DELETE', `${ORG}/git/accounts/${account?.id ?? ''}`)).status).toBe(204);
    expect(await accountsOf(member)).toEqual([]);
    expect(host.counts.grantsEnded).toBe(ended + 1);
    const secrets = await api.db.owner
      .selectFrom('secrets')
      .select(['kind', 'revoked_at'])
      .where('kind', '=', 'git.account')
      .where('revoked_at', 'is', null)
      .execute();
    expect(secrets).toEqual([]);

    // A host that is down does not keep anybody connected.
    await connect(member);
    const [second] = await accountsOf(member);
    host.faults.status = 503;
    expect((await member.call('DELETE', `${ORG}/git/accounts/${second?.id ?? ''}`)).status).toBe(204);
    host.faults.status = null;
    expect(await accountsOf(member)).toEqual([]);
    expect((await api.audit()).at(-1)).toMatchObject({ action: 'git_account.end_grant', outcome: 'failed' });
  });
});

describe('an account', () => {
  it('belongs to its person: an admin sees that it exists and nothing more', async () => {
    await pasted(member, host.addPersonalToken({ login: 'ada' }));
    const [account] = await accountsOf(member);
    const path = `${ORG}/git/accounts/${account?.id ?? ''}`;
    expect(await accountsOf(admin)).toEqual([]);
    expect(await accountsOf(admin, '?owner=all')).toMatchObject([
      { login: 'ada', user: { id: account?.user?.id } },
    ]);
    expect(error(await member.get(`${ORG}/git/accounts?owner=all`))).toEqual([403, 'forbidden', undefined]);
    for (const browser of [admin, other]) {
      expect((await browser.get(`${path}/repositories`)).status).toBe(404);
      expect((await browser.get(`${path}/branches?repository=acme/web`)).status).toBe(404);
      expect((await browser.call('DELETE', path)).status).toBe(404);
      const repository = { fullName: 'acme/web', accountId: account?.id };
      const input = { projectId: api.acme.projectId, harness: 'fake', repository };
      expect((await browser.post(`${ORG}/sessions`, input)).status).toBe(404);
    }
    expect((await viewer.get(`${ORG}/git/accounts`)).status).toBe(403);
    expect((await pasted(viewer, 'github_pat_x')).status).toBe(403);
  });

  it('finds repositories by name and in pages, and branches by their start', async () => {
    await pasted(member, host.addPersonalToken({ login: 'ada' }));
    const [account] = await accountsOf(member);
    const path = `${ORG}/git/accounts/${account?.id ?? ''}`;
    const names = async (query: string) => {
      const { body } = await member.get<GitRepositoryList>(`${path}/repositories${query}`);
      return { names: body.items.map(({ fullName }) => fullName), next: body.nextCursor };
    };
    const first = await names('?limit=2');
    const second = await names(`?limit=2&cursor=${first.next ?? ''}`);
    expect([...first.names, ...second.names].sort()).toEqual(['acme/api', 'acme/web', 'globex/site']);
    expect(second.next).toBeNull();
    expect((await names('?query=ACME')).names).toHaveLength(2);
    expect((await names('?query=nothing')).names).toEqual([]);
    expect((await member.get(`${path}/repositories?cursor=nonsense`)).status).toBe(400);

    const branches = async (query: string) => {
      const answer = await member.get<{ items: GitBranch[] }>(`${path}/branches?repository=${query}`);
      return answer.status === 200 ? answer.body.items.map(({ name }) => name) : error(answer);
    };
    expect((await branches('acme/web')).sort()).toEqual(['feature/a', 'feature/b', 'main']);
    expect(await branches('acme/web&query=feature/b')).toEqual(['feature/b']);
    expect(await branches('acme/unknown')).toEqual([422, 'git_host_failed', 'no_access']);
  });

  it('is renewed once by whoever comes first, and has to be connected again when the host refuses', async () => {
    await connect(member);
    const [account] = await accountsOf(member);
    const path = `${ORG}/git/accounts/${account?.id ?? ''}/branches?repository=acme/web`;
    api.clock.advance(9 * 3_600);
    const before = host.counts.refreshes;
    const answers = await Promise.all([1, 2, 3].map(() => member.get(path)));
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(host.counts.refreshes).toBe(before + 1);

    // The person ended it at the host.
    host.endGrants();
    expect(error(await member.get(path))).toEqual([422, 'git_account_required', 'token_refused']);
    expect(await accountsOf(member)).toMatchObject([{ status: 'reconnect_required' }]);
    expect(await connect(member)).toBe(SUCCESS);
    expect(await accountsOf(member)).toMatchObject([{ id: account?.id, status: 'connected' }]);
    expect((await member.get(path)).status).toBe(200);
  });
});

describe('the App of an organization', () => {
  it('is entered by an admin, never shown with its secret, and used instead of the common one', async () => {
    const path = `${ORG}/git/apps/github`;
    expect((await member.get(path)).status).toBe(403);
    expect((await admin.get<GitAppView>(path)).body).toEqual({
      host: 'github',
      callbackUrl: CALLBACK,
      app: null,
      installationHasApp: true,
    });
    await connect(member);
    const { clientSecret, ...rest } = APP;
    expect((await admin.call('PUT', path, rest)).status).toBe(400);
    const ended = host.counts.grantsEnded;
    const saved = await admin.call<GitAppView>('PUT', path, APP);
    expect(saved.body.app).toMatchObject(rest);
    expect(JSON.stringify(saved.body)).not.toContain(clientSecret);
    // Tokens of the App before are over, so people connect again.
    expect(host.counts.grantsEnded).toBe(ended + 1);
    expect(await accountsOf(member)).toMatchObject([{ status: 'reconnect_required' }]);
    expect(await connect(member)).toBe(SUCCESS);
    const [account] = await accountsOf(member);
    const list = await member.get<GitRepositoryList>(`${ORG}/git/accounts/${account?.id ?? ''}/repositories`);
    expect(list.body.items.map(({ fullName }) => fullName).sort()).toEqual(['acme/api', 'acme/web']);

    // The same client without its secret changes the name only.
    expect((await admin.call('PUT', path, { ...rest, slug: 'renamed' })).status).toBe(200);
    expect(await accountsOf(member)).toMatchObject([{ status: 'connected' }]);
    const { body } = await member.get<{ items: GitHostView[] }>(`${ORG}/git/hosts`);
    expect(body.items).toMatchObject([
      { appAvailable: true, installUrl: `${host.url}/apps/renamed/installations/new` },
      { host: 'gitlab', appSupported: false, appAvailable: false, installUrl: null },
    ]);
    expect((await admin.call('DELETE', path)).status).toBe(204);
    expect((await admin.call('DELETE', path)).status).toBe(404);
    await expectNoTokens();
  });
});

describe('settings', () => {
  it('decide about ways to connect, addresses and owners', async () => {
    await pasted(member, host.addPersonalToken({ login: 'ada' }));
    const create = (repository: object) =>
      member.post(`${ORG}/sessions`, { projectId: api.acme.projectId, harness: 'fake', repository });
    const refusal = (answer: { status: number; body: unknown }) => {
      const { code, details } = (answer.body as ErrorEnvelope).error;
      return [answer.status, code, details?.['setting']];
    };
    const url = `${host.url}/acme/web`;

    await setting('git.allowedOwners', ['github/globex']);
    expect(refusal(await create({ fullName: 'acme/web' }))).toEqual([
      422,
      'not_allowed_by_policy',
      'git.allowedOwners',
    ]);
    expect(refusal(await create({ url }))[2]).toBe('git.allowedOwners');
    const [account] = await accountsOf(member);
    const list = await member.get<GitRepositoryList>(`${ORG}/git/accounts/${account?.id ?? ''}/repositories`);
    expect(list.body.items.map(({ fullName }) => fullName)).toEqual(['globex/site']);
    await setting('git.allowedOwners', []);

    await setting('git.allowPublicUrls', false);
    expect(refusal(await create({ url }))[2]).toBe('git.allowPublicUrls');
    await setting('git.allowPublicUrls', true);

    await setting('git.allowPersonalTokens', false);
    expect(refusal(await pasted(member, 'github_pat_x'))[2]).toBe('git.allowPersonalTokens');
    expect(refusal(await create({ fullName: 'acme/web' }))[2]).toBe('git.allowPersonalTokens');
    await setting('git.allowPersonalTokens', true);

    await setting('git.enabledHosts', []);
    expect(refusal(await create({ url }))[2]).toBe('git.enabledHosts');
    await setting('git.enabledHosts', ['github']);
  });
});

describe('a new session', () => {
  const create = (repository: object) =>
    member.post<Session>(`${ORG}/sessions`, { projectId: api.acme.projectId, harness: 'fake', repository });

  it('takes a public address without an account, and a name only with one', async () => {
    const { body } = await create({ url: `${host.url}/acme/web.git`, ref: 'main' });
    expect(body.repository).toEqual({
      id: expect.any(String) as string,
      host: 'github',
      fullName: 'acme/web',
      url: `${host.url}/acme/web`,
      accountId: null,
      requestedRef: 'main',
      branch: null,
      commit: null,
      directory: null,
      status: 'pending',
      problem: null,
      baseBranch: null,
      // Nothing can be pushed without an account, so there is no branch to make.
      workBranch: null,
      pullRequest: null,
    });
    expect(error(await create({ fullName: 'acme/web' }))).toEqual([422, 'git_account_required', undefined]);
    for (const url of ['https://elsewhere.test/acme/web', `${host.url}/acme`, `${host.url}/a/b/c`]) {
      expect((await create({ url })).status, url).toBe(400);
    }
    const withPassword = `${host.url.replace('//', '//ada:secret-in-address@')}/acme/web`;
    expect((await create({ url: withPassword })).status).toBe(400);
    expect(api.logs.join('')).not.toContain('secret-in-address');
    expect((await create({ fullName: 'acme/web', ref: '--upload-pack=x' })).status).toBe(400);
  });

  it('takes several repositories in their order, each once', async () => {
    const several = (body: object) =>
      member.post<Session>(`${ORG}/sessions`, { projectId: api.acme.projectId, harness: 'fake', ...body });
    const [web, other] = [{ url: `${host.url}/acme/web` }, { url: `${host.url}/octo/open` }];
    const { body } = await several({ repositories: [web, other] });
    expect(body.repositories?.map(({ fullName }) => fullName)).toEqual(['acme/web', 'octo/open']);
    expect(body.repository).toEqual(body.repositories?.[0]);
    const fields = async (input: object) => {
      const answer = await several(input);
      return [answer.status, (answer.body as unknown as ErrorEnvelope).error.details?.['fields']];
    };
    const twice = { url: `${host.url}/ACME/web.git` };
    expect(await fields({ repositories: [web, other, twice] })).toMatchObject([
      400,
      [{ path: 'repositories.2' }],
    ]);
    expect(await fields({ repositories: [web, { url: 'https://elsewhere.test/a/b' }] })).toMatchObject([
      400,
      [{ path: 'repositories.1.url' }],
    ]);
    expect(await fields({ repository: web, repositories: [other] })).toMatchObject([
      400,
      [{ path: 'repositories' }],
    ]);
  });

  it('can be started by a token with the scope, and by a webhook with the account of its owner', async () => {
    await pasted(admin, host.addPersonalToken({ login: 'ada' }));
    const token = async (scopes: string[]) => {
      const input = { organizationId: api.acme.organizationId, name: 'Git', scopes };
      return api.program((await admin.post<CreatedApiToken>('/api/v1/me/tokens', input)).body.token);
    };
    const input = {
      projectId: api.acme.projectId,
      harness: 'fake',
      repository: { fullName: 'acme/web' },
    };
    const without = await token(['session.create']);
    expect((await without.post(`${ORG}/sessions`, input)).status).toBe(403);
    const program = await token(['session.create', 'git_account.use']);
    const started = await program.post<Session>(`${ORG}/sessions`, input);
    expect(started.body.repository).toMatchObject({ fullName: 'acme/web', status: 'pending' });
    expect(await accountsOf(program)).toHaveLength(1);
    // Tokens do not connect accounts, and cannot take somebody's place in a browser.
    expect((await pasted(program, 'github_pat_x')).status).toBe(403);
    expect((await program.post(`${ORG}/git/accounts/oauth/start`, {})).status).toBeGreaterThanOrEqual(400);

    const webhook = {
      name: 'Issues',
      harness: 'fake',
      promptTemplate: 'Fix it',
      projectId: api.acme.projectId,
    };
    const made = await admin.post<CreatedWebhookEndpoint>(`${ORG}/webhooks`, {
      ...webhook,
      repository: { fullName: 'acme/web', ref: 'feature/a' },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.repository).toMatchObject({ fullName: 'acme/web', ref: 'feature/a' });
  });
});

it('ends the accounts of a member who leaves', async () => {
  await connect(other);
  const [account] = await accountsOf(other);
  const ended = host.counts.grantsEnded;
  expect((await admin.call('DELETE', `${ORG}/members/${account?.user?.id ?? ''}`)).status).toBe(204);
  expect(host.counts.grantsEnded).toBe(ended + 1);
  expect(await accountsOf(admin, '?owner=all')).toEqual([]);
});
