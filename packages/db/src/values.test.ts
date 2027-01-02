import { expect, it } from 'vitest';
import { retryDelaySeconds } from './repositories/jobs.ts';
import { dexSubject } from './seed.ts';
import { hashToken, newToken, tokenMatches } from './tokens.ts';
import { newId, toJson } from './values.ts';

it('makes version 7 IDs', () => {
  expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

it('replaces text jsonb cannot hold and keeps valid pairs and literal escapes', () => {
  const parsed: unknown = JSON.parse(toJson({ a: ['x\0y', '\uD83D', '\u{1F600}', '\\u0000'], b: null }));
  expect(parsed).toEqual({ a: ['x\uFFFDy', '\uFFFD', '\u{1F600}', '\\u0000'], b: null });
  expect(toJson(undefined)).toBe('null');
  expect(toJson({ 'x\0y': [{ '\uD83D': 1 }] })).toBe('{"x\uFFFDy":[{"\uFFFD":1}]}');
});

it('matches a token only with its own hash', () => {
  const token = newToken();
  expect(token.length).toBeGreaterThanOrEqual(43);
  expect(tokenMatches(token, hashToken(token))).toBe(true);
  expect(tokenMatches(newToken(), hashToken(token))).toBe(false);
  expect(tokenMatches(token, 'not a hash')).toBe(false);
});

it('encodes subjects as Dex does', () => {
  // Example from the Dex documentation.
  expect(dexSubject('08a8684b-db88-4b73-90a9-3cd1661f5466')).toBe(
    'CiQwOGE4Njg0Yi1kYjg4LTRiNzMtOTBhOS0zY2QxNjYxZjU0NjYSBWxvY2Fs',
  );
});

it('backs off exponentially up to a limit', () => {
  expect([1, 2, 3, 20].map(retryDelaySeconds)).toEqual([5, 10, 20, 600]);
});
