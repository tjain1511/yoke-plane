import { type GitHostFixture, startGitHostFixture } from '@yoke/testing/git-host';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGitHub, type GitHost, type GitHostApp, GitHostError } from './index.ts';

const NOW = new Date('2026-12-29T12:00:00Z');
const REDIRECT = 'https://yoke.test/oauth/git/callback';
const VERIFIER = 'synthetic-verifier-that-is-long-enough-for-pkce-0123456789';
const app: GitHostApp = {
  slug: 'yoke-test',
  clientId: 'Iv1.synthetic',
  clientSecret: 'synthetic-app-secret',
};

let fixture: GitHostFixture;
let github: GitHost;
beforeAll(async () => {
  fixture = await startGitHostFixture();
  github = createGitHub({ webUrl: fixture.url, apiUrl: fixture.apiUrl, deadlineMs: 5_000 });
  fixture.addPerson('ada', 'Ada Lovelace');
  const writers = ['ada'];
  await fixture.addRepository({
    fullName: 'acme/web',
    private: true,
    branches: ['feat/one', 'feat/two'],
    writers,
  });
  await fixture.addRepository({ fullName: 'acme/secret', private: true, writers });
  await fixture.addRepository({ fullName: 'globex/site', private: true });
  fixture.addApp({ ...app, redirectUri: REDIRECT, installedOn: ['acme/web', 'globex/site'] });
});
afterAll(() => fixture.close());
beforeEach(() => {
  Object.assign(fixture.faults, { refreshError: null, status: null, rateLimited: false });
});

const problemOf = async (work: Promise<unknown>) => {
  const error: unknown = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return error instanceof GitHostError ? error.problem : error;
};
/** What the browser brings back after authorizing the App. */
async function visit(answer = 'login=ada', state = 's1'): Promise<URLSearchParams> {
  const url = github.authorizationUrl(app, { redirectUri: REDIRECT, state, verifier: VERIFIER });
  const response = await fetch(`${url}&${answer}`, { redirect: 'manual' });
  return new URL(response.headers.get('location') ?? '').searchParams;
}
const redeem = (callback: URLSearchParams, change: { app?: GitHostApp; verifier?: string } = {}) =>
  github.redeem(change.app ?? app, {
    callback,
    redirectUri: REDIRECT,
    state: 's1',
    verifier: change.verifier ?? VERIFIER,
    now: NOW,
  });
const connect = async () => redeem(await visit());

describe('addresses', () => {
  const real = createGitHub();
  it.each([
    ['https://github.com/acme/web', 'acme/web'],
    ['https://github.com/acme/web.git', 'acme/web'],
    ['https://github.com/acme/web/', 'acme/web'],
    ['https://github.com/acme/.github', 'acme/.github'],
    ['http://github.com/acme/web', 'acme/web'],
    ['https://www.github.com/acme/web', 'acme/web'],
    ['github.com/acme/web', 'acme/web'],
    ['acme/web', 'acme/web'],
    ['  acme/web.git ', 'acme/web'],
    ['git@github.com:acme/web.git', 'acme/web'],
    ['ssh://git@github.com/acme/web.git', 'acme/web'],
    ['git clone git@github.com:acme/web.git', 'acme/web'],
    ['gh repo clone acme/web', 'acme/web'],
    ['https://github.com/acme/web/issues?q=is%3Aopen', 'acme/web'],
    ['https://github.com/acme/web#readme', 'acme/web'],
    ['git@gitlab.com:acme/web.git', undefined],
    ['https://user:password@github.com/acme/web', undefined],
    ['two words', undefined],
    ['https://github.com/acme/web/more', undefined],
    ['https://github.com/acme', undefined],
    ['https://token@github.com/acme/web', undefined],
    ['https://github.com.evil.test/acme/web', undefined],
    ['https://github.com/acme/..', undefined],
    ['nonsense', undefined],
  ])('%s is %s', (address, name) => {
    expect(real.parseAddress(address)?.fullName).toBe(name);
  });

  it.each([
    ['tree/main', { kind: 'path', path: 'main' }],
    ['tree/feat/one', { kind: 'path', path: 'feat/one' }],
    ['blob/feat/one/src/a%20b.ts#L3', { kind: 'path', path: 'feat/one/src/a b.ts' }],
    [`commit/${'a'.repeat(40)}`, { kind: 'commit', commit: 'a'.repeat(40) }],
    [`tree/${'a'.repeat(40)}/src`, { kind: 'commit', commit: 'a'.repeat(40) }],
    ['pull/12/files', { kind: 'pull', number: 12 }],
    ['settings', null],
  ])('%s points into the repository', (rest, at) => {
    expect(real.parseAddress(`https://github.com/acme/web/${rest}`)).toEqual({ fullName: 'acme/web', at });
  });

  it('knows its own', () => {
    expect(real.cloneUrl('acme/web')).toBe('https://github.com/acme/web.git');
    expect(real.isAt('https', 'GitHub.com')).toBe(true);
    expect(real.isAt('http', 'github.com')).toBe(false);
    expect(real.isAt('https', 'github.com:8443')).toBe(false);
    expect(real.installUrl('yoke')).toBe('https://github.com/apps/yoke/installations/new');
    expect(github.isAt('http', new URL(fixture.url).host)).toBe(true);
  });

  it('attributes commits to an address that tells nothing about the person', () => {
    expect(real.author({ id: '7', login: 'ada', displayName: null })).toEqual({
      name: 'ada',
      email: '7+ada@users.noreply.github.com',
    });
  });
});

describe('connecting with the App', () => {
  it('gives a token that ends, and what is needed to renew it', async () => {
    const grant = await connect();
    expect(grant).toMatchObject({
      issuer: `${fixture.url}/login/oauth`,
      clientId: app.clientId,
      expiresAt: '2026-12-29T20:00:00.000Z',
      refreshExpiresAt: '2027-07-01T12:00:00.000Z',
    });
    expect(await github.viewer(grant.accessToken)).toMatchObject({
      login: 'ada',
      displayName: 'Ada Lovelace',
    });

    const next = await github.refresh(app, grant, NOW);
    expect(next.accessToken).not.toBe(grant.accessToken);
    // GitHub refuses with status 200.
    expect(await problemOf(github.refresh(app, grant, NOW))).toBe('token_refused');
  });

  it('is refused with another verifier, another state, another secret, or by the person', async () => {
    const verifier = `another-${VERIFIER}`;
    expect(await problemOf(redeem(await visit(), { verifier }))).toBe('token_refused');
    expect(await problemOf(redeem(await visit('login=ada', 's2')))).toBe('unexpected');
    const wrong = { ...app, clientSecret: 'wrong' };
    expect(await problemOf(redeem(await visit(), { app: wrong }))).toBe('app_refused');
    expect(await problemOf(redeem(await visit('deny=1')))).toBe('access_denied');
  });

  it('can be ended, with every token that came from it', async () => {
    const grant = await connect();
    const scoped = await github.scopedCredential(app, grant.accessToken, 'acme/web');
    await github.endGrant(app, grant.accessToken);
    expect(await problemOf(github.viewer(grant.accessToken))).toBe('token_refused');
    expect(await problemOf(github.viewer(scoped.password))).toBe('token_refused');
    expect(await problemOf(github.refresh(app, grant, NOW))).toBe('token_refused');
    // It is over already.
    await github.endGrant(app, grant.accessToken);
  });
});

describe('repositories', () => {
  it('are those that the App is installed on and the person may read', async () => {
    const { accessToken } = await connect();
    const { items, truncated } = await github.listRepositories(accessToken, 'app');
    expect(items).toMatchObject([{ fullName: 'acme/web', private: true, defaultBranch: 'main' }]);
    expect(truncated).toBe(false);
    expect(await github.getRepository(accessToken, 'acme/web')).toMatchObject({ fullName: 'acme/web' });
    expect(await github.getRepository(accessToken, 'globex/site')).toBeUndefined();
  });

  it('are those of a personal token otherwise', async () => {
    const token = fixture.addPersonalToken({ login: 'ada', repositories: ['acme/secret'] });
    expect(github.isPersonalToken(token)).toBe(true);
    expect(github.isPersonalToken('ghp_synthetic')).toBe(true);
    expect(github.isPersonalToken('glpat-synthetic')).toBe(false);
    const { items } = await github.listRepositories(token, 'token');
    expect(items.map(({ fullName }) => fullName)).toEqual(['acme/secret']);
  });

  it('come in pages, and not without end', async () => {
    const many = await startGitHostFixture();
    try {
      const token = many.addPersonalToken({ login: 'ada' });
      const host = createGitHub({ webUrl: many.url, apiUrl: many.apiUrl });
      many.addManyRepositories(2_300, 'ada');
      const { items, truncated } = await host.listRepositories(token, 'token');
      expect([items.length, truncated]).toEqual([2_000, true]);
      expect(many.counts.apiCalls).toBe(20);
    } finally {
      await many.close();
    }
  });

  it('have branches, which can be searched by their start', async () => {
    const { accessToken } = await connect();
    const names = async (query: { startsWith?: string; page: number; limit: number }) => {
      const { items, hasMore } = await github.listBranches(accessToken, 'acme/web', query);
      return [items.map(({ name }) => name), hasMore];
    };
    expect(await names({ page: 1, limit: 2 })).toEqual([['feat/one', 'feat/two'], true]);
    expect(await names({ page: 2, limit: 2 })).toEqual([['main'], false]);
    expect(await names({ startsWith: 'feat/t', page: 1, limit: 10 })).toEqual([['feat/two'], false]);
    expect(await names({ startsWith: 'feat', page: 1, limit: 1 })).toEqual([['feat/one'], true]);
  });
});

describe('a credential for a machine', () => {
  it('reaches one repository only', async () => {
    fixture.setAccess('globex/site', 'ada', 'write');
    const { accessToken } = await connect();
    const { password } = await github.scopedCredential(app, accessToken, 'acme/web');
    expect(await github.getRepository(accessToken, 'globex/site')).toBeDefined();
    expect(await github.getRepository(password, 'acme/web')).toBeDefined();
    expect(await github.getRepository(password, 'globex/site')).toBeUndefined();
    fixture.setAccess('globex/site', 'ada', 'none');
  });

  it('is refused for what the App does not reach, or when the sign-in is over', async () => {
    const { accessToken } = await connect();
    expect(await problemOf(github.scopedCredential(app, accessToken, 'acme/secret'))).toBe('no_access');
    expect(await problemOf(github.scopedCredential(app, 'ghu_unknown', 'acme/web'))).toBe('token_refused');
  });

  it('only reads when the App may not write', async () => {
    const readOnly = { slug: 'reader', clientId: 'Iv1.reader', clientSecret: 'synthetic-reader-secret' };
    fixture.addApp({ ...readOnly, redirectUri: REDIRECT, installedOn: ['acme/web'], contents: 'read' });
    const url = github.authorizationUrl(readOnly, { redirectUri: REDIRECT, state: 's1', verifier: VERIFIER });
    const response = await fetch(`${url}&login=ada`, { redirect: 'manual' });
    const callback = new URL(response.headers.get('location') ?? '').searchParams;
    const { accessToken } = await redeem(callback, { app: readOnly });
    expect((await github.scopedCredential(readOnly, accessToken, 'acme/web')).password).toMatch(/^ghu_/);
  });
});

it.each([
  [{ status: 502 }, 'unreachable'],
  [{ status: 418 }, 'unexpected'],
  [{ rateLimited: true }, 'rate_limited'],
])('says what is wrong with the host: %j', async (faults, problem) => {
  const token = fixture.addPersonalToken({ login: 'ada' });
  Object.assign(fixture.faults, faults);
  expect(await problemOf(github.viewer(token))).toBe(problem);
});

it('says when a personal token ends', async () => {
  const token = fixture.addPersonalToken({ login: 'ada', expiresAt: new Date('2099-01-01T00:00:00Z') });
  expect((await github.viewer(token)).tokenExpiresAt).toEqual(new Date('2099-01-01T00:00:00Z'));
});

it('never repeats what the host or the caller said', async () => {
  const token = 'github_pat_unknown';
  const error: unknown = await github.viewer(token).catch((thrown: unknown) => thrown);
  const { message, stack } = error as Error;
  expect(`${message}${stack ?? ''}`).not.toContain(token);
});

describe('pull requests', () => {
  const input = { head: 'feat/one', base: 'main', title: 'One', body: 'Text', draft: true };

  it('opens one once, and tells how it stands', async () => {
    const token = fixture.addPersonalToken({ login: 'ada' });
    const first = await github.openPullRequest(token, 'acme/web', input);
    expect(first).toEqual({
      created: true,
      pullRequest: {
        number: 1,
        url: `${fixture.url}/acme/web/pull/1`,
        title: 'One',
        state: 'open',
        draft: true,
        checks: null,
        head: 'feat/one',
        base: 'main',
      },
    });
    expect(await github.openPullRequest(token, 'acme/web', input)).toEqual({ ...first, created: false });
    for (const checks of ['pending', 'passing', 'failing'] as const) {
      fixture.changePullRequest('acme/web', 1, { checks });
      expect((await github.getPullRequest(token, 'acme/web', 1)).checks).toBe(checks);
    }
    fixture.changePullRequest('acme/web', 1, { state: 'merged' });
    expect(await github.getPullRequest(token, 'acme/web', 1)).toMatchObject({
      state: 'merged',
      checks: null,
    });
  });

  it('says why there is none', async () => {
    const token = fixture.addPersonalToken({ login: 'ada' });
    const open = (change: Partial<typeof input>, by = token) =>
      problemOf(github.openPullRequest(by, 'acme/web', { ...input, ...change }));
    expect(await open({ head: 'main' })).toBe('pull_request_refused');
    expect(await open({ head: 'missing', draft: false })).toBe('pull_request_refused');
    const reader = fixture.addPersonalToken({ login: 'ada', write: false });
    expect(await open({ head: 'feat/two' }, reader)).toBe('permission_missing');
    // What a person met who could push: the host told which permission it was.
    const pusher = fixture.addPersonalToken({ login: 'ada', pullRequests: false });
    await expect(
      github.openPullRequest(pusher, 'acme/web', { ...input, head: 'feat/two' }),
    ).rejects.toMatchObject({ permissions: ['Pull requests: Read and write'] });
  });
});

describe('trying a token', () => {
  const missing = async (token: string) => (await github.check(token, 'token')).missing;
  it('names what it lacks, without changing anything', async () => {
    const only = { login: 'ada', repositories: ['acme/web'] };
    expect(await github.check(fixture.addPersonalToken(only), 'token')).toEqual({
      repository: 'acme/web',
      missing: [],
    });
    expect(await missing(fixture.addPersonalToken({ ...only, pullRequests: false }))).toEqual([
      'Pull requests: Read and write',
    ]);
    expect(await missing(fixture.addPersonalToken({ ...only, write: false, pullRequests: true }))).toEqual([
      'Contents: Read and write',
    ]);
  });

  it('knows the scopes of a classic one', async () => {
    const lacks = async (scopes: string[]) =>
      (await github.viewer(fixture.addClassicToken({ login: 'ada', scopes }))).missing;
    expect(await lacks(['repo', 'workflow'])).toEqual([]);
    expect(await lacks(['public_repo'])).toEqual(['repo (scope of a classic token)']);
  });

  it('reads the permissions of an App', async () => {
    const { accessToken } = await connect();
    expect(await github.check(accessToken, 'app')).toEqual({ repository: null, missing: [] });
  });
});

describe('what git may do', () => {
  it('is what git is told', async () => {
    await fixture.addRepository({ fullName: 'acme/open', branches: ['feat/one'] });
    expect(await github.gitAccess('acme/open', null, 'read')).toEqual({
      fullName: 'acme/open',
      defaultBranch: 'main',
      branches: ['feat/one', 'main'],
    });
    expect(await github.gitAccess('acme/open', null, 'write')).toBeUndefined();
    expect(await github.gitAccess('acme/secret', null, 'read')).toBeUndefined();
    const as = (token: string) => github.credential(token, null);
    const reader = as(fixture.addPersonalToken({ login: 'ada', write: false }));
    expect(await github.gitAccess('acme/secret', reader, 'read')).toBeDefined();
    expect(await github.gitAccess('acme/secret', reader, 'write')).toBeUndefined();
    const writer = as(fixture.addPersonalToken({ login: 'ada' }));
    expect(await github.gitAccess('acme/secret', writer, 'write')).toBeDefined();
  });

  it('follows a repository that has another name now, in the API too', async () => {
    await fixture.addRepository({
      fullName: 'acme/before',
      private: true,
      branches: ['b'],
      writers: ['ada'],
    });
    fixture.renameRepository('acme/before', 'acme/after');
    const token = fixture.addPersonalToken({ login: 'ada' });
    const access = await github.gitAccess('acme/before', github.credential(token, null), 'read');
    expect(access?.fullName).toBe('acme/after');
    expect(await github.getRepository(token, 'acme/before')).toMatchObject({ fullName: 'acme/after' });
    const input = { head: 'b', base: 'main', title: 'B', body: '', draft: false };
    expect((await github.openPullRequest(token, 'acme/before', input)).created).toBe(true);
  });
});

describe('readFiles', () => {
  const FILES = {
    'skills/review/SKILL.md': 'Do it.',
    'skills/review/run.sh': '#!/bin/sh\n',
    'skills/review/deep/note.txt': 'x'.repeat(200),
  };
  const all = { choose: <T>(entries: readonly T[]) => entries, maxBytes: 10_000 };
  const text = (files: { path: string; executable: boolean; content: Uint8Array }[]) =>
    files.map(({ path, executable, content }) => [path, executable, Buffer.from(content).toString()]);
  beforeAll(async () => {
    await fixture.addRepository({ fullName: 'acme/skills', files: FILES, branches: ['feat/x'] });
    await fixture.addRepository({ fullName: 'acme/hidden', files: FILES, private: true, readers: ['ada'] });
  });

  it('reads a folder of a commit, without a token what everybody can read', async () => {
    const commit = fixture.git('acme/skills', 'rev-parse', 'main');
    for (const ref of [null, 'main', commit]) {
      const read = await github.readFiles(null, 'acme/skills', { ref, path: 'skills/review', ...all });
      expect(read).toMatchObject({ commit, truncated: false });
      expect(text(read.files)).toEqual([
        ['SKILL.md', false, 'Do it.'],
        ['deep/note.txt', false, 'x'.repeat(200)],
        ['run.sh', true, '#!/bin/sh\n'],
      ]);
    }
    const branch = await github.readFiles(null, 'acme/skills', { ref: 'feat/x', path: '', ...all });
    expect(branch.files.map(({ path }) => path)).toContain('BRANCH');
  });

  it('reads only what was chosen, and not more than allowed', async () => {
    const input = { ref: null, path: 'skills', maxBytes: 100 };
    const read = await github.readFiles(null, 'acme/skills', {
      ...input,
      choose: (entries) => entries.filter(({ path }) => path.endsWith('SKILL.md')),
    });
    expect(text(read.files)).toEqual([['review/SKILL.md', false, 'Do it.']]);
    const tooMuch = github.readFiles(null, 'acme/skills', { ...all, ...input });
    expect(await problemOf(tooMuch)).toBe('unexpected');
  });

  it('reads everything of a commit in one file', async () => {
    const commit = fixture.git('acme/skills', 'rev-parse', 'feat/x');
    const read = await github.readArchive(null, 'acme/skills', 'feat/x');
    expect(read.commit).toBe(commit);
    expect(Buffer.from(read.zip).includes('acme-skills/skills/review/SKILL.md')).toBe(true);
    const hidden = (key: string | null) => github.readArchive(key, 'acme/hidden', null);
    expect((await hidden(fixture.addPersonalToken({ login: 'ada' }))).zip.length).toBeGreaterThan(100);
    expect(await problemOf(hidden(null))).toBe('no_access');
    expect(await problemOf(github.readArchive(null, 'acme/skills', 'nope'))).toBe('no_access');
  });

  it('says no_access for whatever is not there for the asker', async () => {
    const ask = (key: string | null, name: string, rest = {}) =>
      problemOf(github.readFiles(key, name, { ref: null, path: 'skills', ...all, ...rest }));
    expect(await ask(fixture.addPersonalToken({ login: 'ada' }), 'acme/hidden')).toBeUndefined();
    expect(await ask(null, 'acme/hidden')).toBe('no_access');
    expect(await ask(null, 'acme/skills', { ref: 'nope' })).toBe('no_access');
    expect(await ask(null, 'acme/skills', { path: 'nope' })).toBe('no_access');
  });
});
