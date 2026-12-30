import { createCipheriv, createDecipheriv, type KeyObject, randomBytes } from 'node:crypto';
import type { SealedSecret } from '@yoke/db';
import { SecretUnavailableError } from './errors.ts';
import type { Keyring } from './keyring.ts';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Where a value belongs. It is authenticated with the value, which therefore opens nowhere else. */
export interface SecretAddress {
  organizationId: string;
  secretId: string;
  version: number;
}

const valueContext = ({ organizationId, secretId, version }: SecretAddress): Buffer =>
  Buffer.from(JSON.stringify(['yoke.secret.value.v1', organizationId, secretId, version]));
const keyContext = ({ organizationId, secretId, version }: SecretAddress, keyId: string): Buffer =>
  Buffer.from(JSON.stringify(['yoke.secret.key.v1', organizationId, secretId, version, keyId]));

function encrypt(key: KeyObject | Buffer, plain: Buffer, context: Buffer): { iv: Buffer; sealed: Buffer } {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES }).setAAD(context);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { iv, sealed: Buffer.concat([body, cipher.getAuthTag()]) };
}

/** Throws when the key, the context or any byte is not the one it was sealed with. */
function decrypt(key: KeyObject | Buffer, iv: Buffer, sealed: Buffer, context: Buffer): Buffer {
  const end = sealed.length - TAG_BYTES;
  if (end < 0) throw new Error('too short');
  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES })
    .setAAD(context)
    .setAuthTag(sealed.subarray(end));
  return Buffer.concat([decipher.update(sealed.subarray(0, end)), decipher.final()]);
}

function wrap(keyring: Keyring, address: SecretAddress, dataKey: Buffer) {
  const keyId = keyring.currentKeyId;
  const key = keyring.keys.get(keyId);
  if (!key) throw new Error('the keyring does not contain its current key');
  const { iv, sealed } = encrypt(key, dataKey, keyContext(address, keyId));
  return { keyId, wrappedKey: Buffer.concat([iv, sealed]) };
}

function unwrap(
  keyring: Keyring,
  address: SecretAddress,
  { keyId, wrappedKey }: Pick<SealedSecret, 'keyId' | 'wrappedKey'>,
): Buffer {
  const key = keyring.keys.get(keyId);
  if (!key) throw new Error('unknown key');
  const iv = wrappedKey.subarray(0, IV_BYTES);
  return decrypt(key, iv, wrappedKey.subarray(IV_BYTES), keyContext(address, keyId));
}

/** Encrypts a value with a data key of its own, and that key with the current key-encryption key. */
export function seal(keyring: Keyring, address: SecretAddress, value: string): SealedSecret {
  const dataKey = randomBytes(KEY_BYTES);
  const plain = Buffer.from(value);
  try {
    const { iv, sealed } = encrypt(dataKey, plain, valueContext(address));
    return { ...wrap(keyring, address, dataKey), nonce: iv, ciphertext: sealed };
  } finally {
    dataKey.fill(0);
    plain.fill(0);
  }
}

/** Throws `SecretUnavailableError` without a hint as to what was wrong. */
export function open(keyring: Keyring, address: SecretAddress, sealed: SealedSecret): string {
  let dataKey: Buffer | undefined;
  let plain: Buffer | undefined;
  try {
    dataKey = unwrap(keyring, address, sealed);
    plain = decrypt(dataKey, sealed.nonce, sealed.ciphertext, valueContext(address));
    return plain.toString();
  } catch {
    throw new SecretUnavailableError('unreadable');
  } finally {
    dataKey?.fill(0);
    plain?.fill(0);
  }
}

/** Wraps the data key with the current key-encryption key. The value itself is not touched. */
export function rewrapKey(
  keyring: Keyring,
  address: SecretAddress,
  sealed: Pick<SealedSecret, 'keyId' | 'wrappedKey'>,
): Pick<SealedSecret, 'keyId' | 'wrappedKey'> {
  let dataKey: Buffer | undefined;
  try {
    dataKey = unwrap(keyring, address, sealed);
    return wrap(keyring, address, dataKey);
  } catch {
    throw new SecretUnavailableError('unreadable');
  } finally {
    dataKey?.fill(0);
  }
}
