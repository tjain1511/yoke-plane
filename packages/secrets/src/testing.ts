import { randomBytes } from 'node:crypto';
import { type Keyring, keyringFrom, secretsEnv } from './keyring.ts';

/** A new random key in the form of `YOKE_SECRETS_KEK`. */
export const testKey = (id: string): string => `${id}:${randomBytes(32).toString('base64')}`;

/** A keyring as the environment would give it: the current key, then the others. */
export const testKeyring = (current: string = testKey('test'), ...others: string[]): Keyring =>
  keyringFrom(secretsEnv.parse({ YOKE_SECRETS_KEK: current, YOKE_SECRETS_KEKS: others.join(',') }));
