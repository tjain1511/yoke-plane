import { describe, expect, it } from 'vitest';
import { GitOwner, GitRef, GitRepositoryName, SessionRepositoryInput } from './index.ts';

describe('the repository of a session', () => {
  const id = '0198a000-0000-7000-8000-000000000001';
  it.each([
    ['a name', { fullName: 'acme/web' }, true],
    ['a name, an account and a branch', { fullName: 'acme/web', accountId: id, ref: 'feat/a' }, true],
    ['an address', { url: 'https://github.com/acme/web' }, true],
    ['nothing', {}, false],
    ['both', { fullName: 'acme/web', url: 'https://github.com/acme/web' }, false],
    ['an address with an account', { url: 'https://github.com/acme/web', accountId: id }, false],
    ['another protocol', { url: 'ssh://git@github.com/acme/web' }, false],
    ['a file', { url: 'file:///etc' }, false],
    ['another host', { host: 'elsewhere', fullName: 'acme/web' }, false],
  ])('%s', (_name, input, accepted) => {
    expect(SessionRepositoryInput.safeParse(input).success).toBe(accepted);
  });

  it('is at GitHub unless it says something else', () => {
    expect(SessionRepositoryInput.parse({ fullName: 'acme/web' }).host).toBe('github');
  });
});

it.each([
  ['acme/web', true],
  ['acme/.github', true],
  ['group/sub/project', true],
  ['acme', false],
  ['acme/..', false],
  ['../web', false],
  ['acme/web?x', false],
  ['-acme/web', false],
])('%s as the name of a repository', (name, accepted) => {
  expect(GitRepositoryName.safeParse(name).success).toBe(accepted);
});

// They become arguments of git.
it.each([
  ['main', true],
  ['feat/ünï', true],
  ['v1.2.3', true],
  ['0123456789abcdef0123456789abcdef01234567', true],
  ['--upload-pack=x', false],
  ['-b', false],
  ['a b', false],
  ['a..b', false],
  ['a:b', false],
  ['a@{1}', false],
  ['a.lock', false],
  ['a/', false],
  ['/a', false],
  ['.a', false],
  ['a//b', false],
  ['a\nb', false],
  ['@', false],
])('%j as a ref', (ref, accepted) => {
  expect(GitRef.safeParse(ref).success).toBe(accepted);
});

it('names an owner with its host', () => {
  for (const right of ['github/Acme-1', 'gitlab/acme', 'gitlab/acme/shop.eu']) {
    expect(GitOwner.safeParse(right).success).toBe(true);
  }
  for (const wrong of ['acme', 'github/', 'gitlab/', 'github/a/b', 'gitlab/a//b', 'gitlab/../a', 'other/a']) {
    expect(GitOwner.safeParse(wrong).success).toBe(false);
  }
});
