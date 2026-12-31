import { hkdfSync, type KeyObject } from 'node:crypto';
import type { Keyring } from './keyring.ts';

const derive = (key: KeyObject, purpose: string, id: string): string =>
  Buffer.from(hkdfSync('sha256', key, 'yoke/token/v1', `${purpose}\0${id}`, 32)).toString('base64url');

/**
 * A token of 256 bits that follows from its ID and the current key-encryption key. It is stored nowhere,
 * and still a process that has the keys can find it again. Use an ID only once.
 */
export function deriveToken({ currentKeyId, keys }: Keyring, purpose: string, id: string): string {
  const key = keys.get(currentKeyId);
  if (!key) throw new Error(`the key "${currentKeyId}" is not in the keyring`);
  return derive(key, purpose, id);
}

/** The same token again, also when the current key has changed since. Undefined when its key is gone. */
export function recoverToken(
  { keys }: Keyring,
  purpose: string,
  id: string,
  matches: (token: string) => boolean,
): string | undefined {
  return [...keys.values()].map((key) => derive(key, purpose, id)).find(matches);
}
