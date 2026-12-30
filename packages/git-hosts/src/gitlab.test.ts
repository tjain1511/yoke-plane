import { type GitHostFixture, startGitHostFixture } from '@yoke/testing/git-host';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGitLab, type GitHost, GitHostError } from './index.ts';

let fixture: GitHostFixture;
let gitlab: GitHost;
let token: string;
const PROJECT = 'acme/shop/web';
beforeAll(async () => {
  fixture = await startGitHostFixture();
  gitlab = createGitLab({ webUrl: fixture.url, deadlineMs: 5_000 });
  fixture.addPerson('ada', 'Ada Lovelace');
  await fixture.addRepository({
    fullName: PROJECT,
    private: true,
    branches: ['feat/one', 'feat/two'],
    writers: ['ada'],
  });
  await fixture.addRepository({ fullName: 'acme/open', readers: ['ada'] });
  await fixture.addRepository({ fullName: 'globex/site', private: true });
  token = fixture.addGitLabToken({ login: 'ada', expiresAt: new Date('2030-02-03T00:00:00Z') });
});
afterAll(() => fixture.close());
beforeEach(() => {
  Object.assign(fixture.faults, { status: null, rateLimited: false });
});

const problemOf = async (work: Promise<unknown>) => {
  const error: unknown = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return error instanceof GitHostError ? error.problem : error;
};

describe('addresses', () => {
  const real = createGitLab();
  it.each([
    ['https://gitlab.com/acme/web', 'acme/web'],
    ['https://gitlab.com/acme/shop/web.git', 'acme/shop/web'],
    ['https://gitlab.com/acme/shop/web/', 'acme/shop/web'],
    ['https://gitlab.com/acme/web/-/tree/main', 'acme/web'],
    ['git@gitlab.com:acme/shop/web.git', 'acme/shop/web'],
    ['https://gitlab.com/acme', undefined],
    ['https://token@gitlab.com/acme/web', undefined],
    ['https://gitlab.com.evil.test/acme/web', undefined],
    ['nonsense', undefined],
  ])('%s is %s', (url, name) => {
    expect(real.parseAddress(url)?.fullName).toBe(name);
  });

  it('knows its own, also below a path', () => {
    expect(real).toMatchObject({ name: 'GitLab', takesApp: false, pullRequestName: 'merge request' });
    expect(real.cloneUrl('acme/shop/web')).toBe('https://gitlab.com/acme/shop/web.git');
    expect(real.isAt('https', 'GitLab.com')).toBe(true);
    const below = createGitLab({ webUrl: 'https://code.example.test/gitlab/' });
    expect(below.name).toBe('GitLab (code.example.test)');
    expect(below.parseAddress('https://code.example.test/gitlab/acme/web')?.fullName).toBe('acme/web');
    expect(below.parseAddress('https://code.example.test/other/acme/web')).toBeUndefined();
    expect(below.author({ id: '7', login: 'ada', displayName: null })).toEqual({
      name: 'ada',
      email: '7-ada@users.noreply.code.example.test',
    });
  });

  it('takes only its own tokens at gitlab.com', () => {
    expect(real.isPersonalToken('glpat-x')).toBe(true);
    expect(real.isPersonalToken('github_pat_x')).toBe(false);
    expect(gitlab.isPersonalToken('anything')).toBe(true);
  });
});

it('has no App', async () => {
  const app = { slug: 's', clientId: 'c', clientSecret: 's' };
  expect(await problemOf(gitlab.endGrant(app, 't'))).toBe('app_required');
  expect(await problemOf(gitlab.scopedCredential(app, 't', PROJECT))).toBe('app_required');
});

it('finds out whose token it is, and what it reaches', async () => {
  expect(await gitlab.viewer(token)).toEqual({
    id: expect.any(String) as string,
    login: 'ada',
    displayName: 'Ada Lovelace',
    tokenExpiresAt: new Date('2030-02-03T00:00:00Z'),
    missing: [],
  });
  const { items, truncated } = await gitlab.listRepositories(token, 'token');
  expect(truncated).toBe(false);
  expect(items.map((item) => [item.fullName, item.private, item.defaultBranch])).toEqual([
    [PROJECT, true, 'main'],
    ['acme/open', false, 'main'],
  ]);
  expect((await gitlab.getRepository(token, PROJECT))?.fullName).toBe(PROJECT);
  expect(await gitlab.getRepository(token, 'globex/site')).toBeUndefined();
  const branches = await gitlab.listBranches(token, PROJECT, { startsWith: 'feat/', page: 1, limit: 1 });
  expect(branches).toMatchObject({ items: [{ name: 'feat/one' }], hasMore: true });
  expect(gitlab.credential(token, null)).toMatchObject({ username: 'oauth2', password: token });
});

it('opens a merge request once, and tells how it stands', async () => {
  const input = { head: 'feat/one', base: 'main', title: 'One', body: 'Text', draft: true };
  const first = await gitlab.openPullRequest(token, PROJECT, input);
  expect(first).toEqual({
    created: true,
    pullRequest: {
      number: 1,
      url: `${fixture.url}/${PROJECT}/-/merge_requests/1`,
      title: 'Draft: One',
      state: 'open',
      draft: true,
      checks: null,
      head: 'feat/one',
      base: 'main',
    },
  });
  const again = await gitlab.openPullRequest(token, PROJECT, input);
  expect(again).toEqual({ ...first, created: false });

  for (const checks of ['pending', 'passing', 'failing'] as const) {
    fixture.changePullRequest(PROJECT, 1, { checks });
    expect((await gitlab.getPullRequest(token, PROJECT, 1)).checks).toBe(checks);
  }
  for (const state of ['closed', 'merged'] as const) {
    fixture.changePullRequest(PROJECT, 1, { state });
    expect((await gitlab.getPullRequest(token, PROJECT, 1)).state).toBe(state);
  }
  const same = { ...input, head: 'main' };
  expect(await problemOf(gitlab.openPullRequest(token, PROJECT, same))).toBe('pull_request_refused');
  const reader = fixture.addGitLabToken({ login: 'ada', write: false });
  expect(await problemOf(gitlab.openPullRequest(reader, PROJECT, { ...input, head: 'feat/two' }))).toBe(
    'permission_missing',
  );
});

it('says what went wrong', async () => {
  expect(await problemOf(gitlab.viewer('wrong'))).toBe('token_refused');
  fixture.faults.status = 429;
  expect(await problemOf(gitlab.viewer(token))).toBe('rate_limited');
  fixture.faults.status = 502;
  expect(await problemOf(gitlab.viewer(token))).toBe('unreachable');
  expect(await problemOf(createGitLab({ webUrl: 'http://127.0.0.1:9' }).viewer(token))).toBe('unreachable');
});
