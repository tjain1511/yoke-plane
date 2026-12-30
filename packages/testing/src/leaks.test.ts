import { expect, it } from 'vitest';
import { findLeaks } from './leaks.ts';

const secret = 'synthetic "secret" & more=1/é';
const leaks = (text: string) => findLeaks(text, { key: secret }).length > 0;

it.each([
  ['as it is', `x${secret}y`],
  ['in JSON', JSON.stringify({ secret })],
  ['in JSON in JSON', JSON.stringify({ line: JSON.stringify({ secret }) })],
  ['in an address', `https://a.test/?q=${encodeURIComponent(secret)}`],
  ['in a form', new URLSearchParams({ secret }).toString()],
  ['in hex', Buffer.from(secret).toString('hex')],
  ...['', 'a', 'ab', 'user:'].flatMap((before) =>
    (['base64', 'base64url'] as const).map((form) => [
      `in ${form} after "${before}"`,
      Buffer.from(`${before}${secret} and more`).toString(form),
    ]),
  ),
] as [string, string][])('finds a secret %s', (_how, text) => {
  expect(leaks(text)).toBe(true);
});

it('says which secret and never what it is', () => {
  expect(findLeaks(secret, { key: secret, other: 'synthetic-other-value' })).toEqual(['key (plain)']);
  expect(leaks('nothing here')).toBe(false);
});
