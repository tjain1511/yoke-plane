import { expect, it } from 'vitest';
import { isLocalPath } from './return-to.ts';

it.each(['/', '/sessions/1?tab=events#last', '/a//b', '/login?next=https://example.test'])(
  'accepts %s',
  (path) => {
    expect(isLocalPath(path)).toBe(true);
  },
);

it.each([
  '',
  'sessions',
  'https://evil.test',
  '//evil.test',
  '/\\evil.test',
  '/\t/evil.test',
  '\\\\evil.test',
  ' //evil.test',
  'javascript:alert(1)',
  '/ok\r\nset-cookie: a=b',
])('refuses %j', (path) => {
  expect(isLocalPath(path)).toBe(false);
});
