import type { SettingEntry, SettingKey, SettingScope } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { githubTokenDenial } from './github-token.ts';
import { resolveSettings } from './settings.ts';

const denied = (scope: SettingScope, said: Partial<Record<SettingKey, Partial<SettingEntry>>>) =>
  githubTokenDenial(
    resolveSettings([
      {
        scope,
        entries: Object.fromEntries(
          Object.entries(said).map(([key, entry]) => [key, { locked: false, ...entry }]),
        ),
      },
    ]),
  )?.setting ?? null;

describe('the token of a GitHub connection on a machine', () => {
  it('is there when nobody said anything', () => {
    expect(githubTokenDenial(resolveSettings([]))).toBeNull();
  });

  it.each<[string, Parameters<typeof denied>, string | null]>([
    ['the switch of a person', ['user', { 'git.machineToken': { value: false } }], 'git.machineToken'],
    [
      'the chosen repositories only',
      ['organization', { 'git.repositoryAccess': { value: 'selected' } }],
      'git.repositoryAccess',
    ],
    [
      'the default, locked by somebody',
      ['organization', { 'git.repositoryAccess': { locked: true } }],
      'git.repositoryAccess',
    ],
    [
      'certain owners only',
      ['project', { 'git.allowedOwners': { value: ['github/acme'] } }],
      'git.allowedOwners',
    ],
    ['every repository of the account', ['project', { 'git.repositoryAccess': { value: 'account' } }], null],
  ])('follows %s', (_name, said, expected) => {
    expect(denied(...said)).toBe(expected);
  });
});

it('keeps the values of connections to turns where the organization caps it', () => {
  const key = 'secrets.availability';
  const resolved = resolveSettings([
    { scope: 'organization', entries: { [key]: { locked: false, cap: ['turn'] } } },
    { scope: 'user', entries: { [key]: { locked: false, value: 'machine' } } },
  ])[key];
  expect(resolved).toMatchObject({ value: 'turn', cappedBy: 'organization' });
  expect(resolveSettings([])[key].value).toBe('machine');
});
