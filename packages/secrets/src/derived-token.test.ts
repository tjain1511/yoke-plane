import { describe, expect, it } from 'vitest';
import { deriveToken, recoverToken } from './derived-token.ts';
import { testKey, testKeyring } from './testing.ts';

describe('derived tokens', () => {
  const old = testKey('old');
  const keyring = testKeyring(old);
  const token = deriveToken(keyring, 'start', 'a');
  const matches = (candidate: string) => candidate === token;

  it('has 256 bits, and is another one for each key, purpose and ID', () => {
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(deriveToken(keyring, 'start', 'a')).toBe(token);
    expect(deriveToken(keyring, 'start', 'b')).not.toBe(token);
    expect(deriveToken(keyring, 'other', 'a')).not.toBe(token);
    expect(deriveToken(testKeyring(testKey('old')), 'start', 'a')).not.toBe(token);
  });

  it('is found again after a change of the key, as long as the old key is known', () => {
    expect(recoverToken(testKeyring(testKey('new'), old), 'start', 'a', matches)).toBe(token);
    expect(recoverToken(testKeyring(testKey('new')), 'start', 'a', matches)).toBeUndefined();
  });
});
