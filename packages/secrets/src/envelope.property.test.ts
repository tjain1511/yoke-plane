import { fc } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';
import { open, rewrapKey, seal, type SecretAddress } from './envelope.ts';
import { SecretUnavailableError } from './errors.ts';
import { testKey, testKeyring } from './testing.ts';

const value = fc.string({ unit: 'binary', maxLength: 200 });
const address: fc.Arbitrary<SecretAddress> = fc.record({
  organizationId: fc.string({ maxLength: 4 }),
  secretId: fc.string({ maxLength: 4 }),
  version: fc.nat(3),
});
const names = ['a', 'b', 'c'];
const keys = names.map(testKey);

it('a value is the same after its key was wrapped again any number of times', () => {
  fc.assert(
    fc.property(
      value,
      address,
      fc.array(fc.nat(keys.length - 1), { minLength: 1 }),
      (value, address, moves) => {
        const ringOf = (at: number) => testKeyring(keys[at], ...keys.filter((_, index) => index !== at));
        let sealed = seal(ringOf(0), address, value);
        for (const at of moves) {
          sealed = { ...sealed, ...rewrapKey(ringOf(at), address, sealed) };
          // From now on no other key is needed.
          expect(open(testKeyring(keys[at]), address, sealed)).toBe(value);
        }
      },
    ),
  );
});

it('a value opens at no other address, and not with any byte changed, added or missing', () => {
  const keyring = testKeyring();
  const field = fc.constantFrom('ciphertext', 'wrappedKey', 'nonce');
  const refused = (work: () => unknown) => {
    expect(work).toThrow(SecretUnavailableError);
  };
  fc.assert(
    fc.property(
      value,
      address,
      address,
      field,
      fc.nat(),
      fc.integer({ min: 1, max: 255 }),
      (value, one, other, field, at, bits) => {
        const sealed = seal(keyring, one, value);
        if (JSON.stringify(one) !== JSON.stringify(other)) {
          refused(() => open(keyring, other, sealed));
          refused(() => rewrapKey(keyring, other, sealed));
        }
        const bytes = sealed[field];
        const changed = Buffer.from(bytes);
        changed.writeUInt8(changed.readUInt8(at % bytes.length) ^ bits, at % bytes.length);
        for (const wrong of [
          changed,
          bytes.subarray(0, at % bytes.length),
          Buffer.concat([bytes, Buffer.from([bits])]),
        ]) {
          refused(() => open(keyring, one, { ...sealed, [field]: wrong }));
        }
      },
    ),
  );
});
