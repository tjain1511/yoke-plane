import { describe, expect, it } from 'vitest';
import { open, rewrapKey, seal, type SecretAddress } from './envelope.ts';
import { SecretUnavailableError } from './errors.ts';
import { testKey, testKeyring } from './testing.ts';

const VALUE = 'synthetic-secret-é-7f3a';
const address: SecretAddress = { organizationId: 'org-1', secretId: 'secret-1', version: 1 };
const keyring = testKeyring();

describe('envelope', () => {
  it('opens what it sealed, and never seals twice alike', () => {
    const [one, two] = [seal(keyring, address, VALUE), seal(keyring, address, VALUE)];
    expect(open(keyring, address, one)).toBe(VALUE);
    expect(open(keyring, address, two)).toBe(VALUE);
    expect(one.ciphertext.equals(two.ciphertext)).toBe(false);
    expect(one.ciphertext.includes(VALUE)).toBe(false);
  });

  it('does not accept the value of one record with the data key of another', () => {
    const mine = seal(keyring, address, VALUE);
    const theirs = seal(keyring, { ...address, secretId: 'secret-2' }, 'other');
    const mixed = { ...theirs, keyId: mine.keyId, wrappedKey: mine.wrappedKey };
    expect(() => open(keyring, address, mixed)).toThrow(SecretUnavailableError);
  });

  it('moves to a new key without changing the value, and then does not need the old key', () => {
    const [oldKey, newKey] = [testKey('k1'), testKey('k2')];
    const sealed = seal(testKeyring(oldKey), address, VALUE);
    const moved = { ...sealed, ...rewrapKey(testKeyring(newKey, oldKey), address, sealed) };
    expect(moved.keyId).toBe('k2');
    expect(moved.ciphertext).toBe(sealed.ciphertext);
    expect(open(testKeyring(newKey), address, moved)).toBe(VALUE);
    expect(() => open(testKeyring(oldKey), address, moved)).toThrow(SecretUnavailableError);
    expect(() => open(testKeyring(newKey), address, sealed)).toThrow(SecretUnavailableError);
  });
});
