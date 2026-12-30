import { describe, expect, it } from 'vitest';
import { commitAuthor, gitDenial, isSameRepository, refToClone, slugOf, workBranchName } from './git.ts';
import { resolveSettings, type SettingLayer, validateChange, SETTINGS } from './settings.ts';

const organization = (values: Record<string, unknown>): SettingLayer => ({
  scope: 'organization',
  entries: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value, locked: false }])),
});

describe('what the settings allow', () => {
  const use = { host: 'github', auth: 'app', fullName: 'Acme/web' } as const;
  const denial = (values: Record<string, unknown>, of: Parameters<typeof gitDenial>[1] = use) =>
    gitDenial(resolveSettings([organization(values)]), of)?.setting;

  it('is everything by default', () => {
    for (const auth of ['app', 'token', null] as const) expect(denial({}, { ...use, auth })).toBeUndefined();
  });

  it('can be less', () => {
    expect(denial({ 'git.enabledHosts': [] })).toBe('git.enabledHosts');
    expect(denial({ 'git.allowPersonalTokens': false })).toBeUndefined();
    expect(denial({ 'git.allowPersonalTokens': false }, { ...use, auth: 'token' })).toBe(
      'git.allowPersonalTokens',
    );
    expect(denial({ 'git.allowPublicUrls': false }, { ...use, auth: null })).toBe('git.allowPublicUrls');
    expect(denial({ 'git.allowedOwners': ['github/acme'] })).toBeUndefined();
    expect(denial({ 'git.allowedOwners': ['github/globex'] })).toBe('git.allowedOwners');
    // It is not about one repository.
    expect(denial({ 'git.allowedOwners': ['github/globex'] }, { host: 'github', auth: 'app' })).toBe(
      undefined,
    );
  });

  it('covers the groups in a group', () => {
    const allowed = { 'git.allowedOwners': ['gitlab/Acme'] };
    const project = (fullName: string) => denial(allowed, { host: 'gitlab', auth: 'token', fullName });
    expect(project('acme/web')).toBeUndefined();
    expect(project('acme/shop/web')).toBeUndefined();
    expect(project('acme-evil/web')).toBe('git.allowedOwners');
    expect(denial(allowed)).toBe('git.allowedOwners');
  });

  it('lets a project only take away from the owners of its organization', () => {
    const layers = [organization({ 'git.allowedOwners': ['github/acme', 'github/globex'] })];
    const change = (value: string[]) =>
      validateChange(SETTINGS, layers, { scope: 'project', key: 'git.allowedOwners', value });
    expect(change(['github/ACME']).ok).toBe(true);
    expect(change(['github/initech']).ok).toBe(false);
    expect(change([]).ok).toBe(false);
  });
});

it.each([
  ['acme/web', 'Acme/Web.git', true],
  ['acme/web', '/acme/web/', true],
  ['acme/web', 'acme/web2', false],
  ['acme/web', 'acme/web/../other', false],
])('%s and %s', (a, b, same) => {
  expect(isSameRepository(a, b)).toBe(same);
});

it('goes back to where the session was', () => {
  expect(refToClone({ requestedRef: 'main', branch: 'feat', commit: 'c' })).toEqual({
    ref: 'feat',
    fallbackRef: 'main',
  });
  expect(refToClone({ requestedRef: null, branch: null, commit: null })).toEqual({
    ref: null,
    fallbackRef: null,
  });
  expect(refToClone({ requestedRef: 'v1', branch: null, commit: 'c' }).ref).toBe('c');
});

describe('the branch of a session', () => {
  const id = '0193f3a0-0000-7000-8000-00001a2b3c4d';
  it.each([
    ['yoke/{id}-{title}', 'Fix the Login: Groß & Co.', 'yoke/1a2b3c4d-fix-the-login-gro-co'],
    ['yoke/{id}-{title}', '修正', 'yoke/1a2b3c4d'],
    ['{title}/{id}', '!!!', 'yoke/1a2b3c4d'],
    ['agent/{title}/{id}', '!!!', 'agent/1a2b3c4d'],
    ['work-{id}', 'anything', 'work-1a2b3c4d'],
  ])('%s for "%s" is %s', (pattern, title, name) => {
    expect(workBranchName(pattern, { id, title })).toBe(name);
  });

  it('stays short, and ends with a whole word', () => {
    expect(slugOf('one two three four five six seven eight nine ten')).toBe(
      'one-two-three-four-five-six-seven-eight',
    );
    expect(slugOf('x'.repeat(100))).toHaveLength(40);
  });
});

it('attributes commits to what the settings say, and else to the git account', () => {
  const account = { name: 'ada', email: '7+ada@users.noreply.github.com' };
  const author = (values: Record<string, unknown>, of: typeof account | null = account) =>
    commitAuthor(resolveSettings([organization(values)]), of);
  expect(author({})).toEqual(account);
  expect(author({ 'git.commitName': 'Ada L.' })).toEqual({ ...account, name: 'Ada L.' });
  expect(author({}, null)).toBeNull();
  expect(author({ 'git.commitName': 'A', 'git.commitEmail': 'a@b.test' }, null)).toEqual({
    name: 'A',
    email: 'a@b.test',
  });
});
