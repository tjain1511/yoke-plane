import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 256 random bits. Give it to its holder once and store only `hashToken(token)`. */
export const newToken = (): string => randomBytes(32).toString('base64url');

/** A plain hash is enough because the token is random, not a password someone chose. */
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Compares in constant time. */
export function tokenMatches(token: string, hash: string): boolean {
  const expected = Buffer.from(hash, 'hex');
  const actual = Buffer.from(hashToken(token), 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const API_TOKEN = /^yk_([0-9a-f]{12})_[\w-]{43}$/;

/** A token for the public API: `yk_<prefix>_<secret>`. Store the prefix and the hash only. */
export function newApiToken(): { token: string; prefix: string; hash: string } {
  const prefix = randomBytes(6).toString('hex');
  const token = `yk_${prefix}_${newToken()}`;
  return { token, prefix, hash: hashToken(token) };
}

export function parseApiToken(token: string): { prefix: string; hash: string } | undefined {
  const prefix = API_TOKEN.exec(token)?.[1];
  return prefix === undefined ? undefined : { prefix, hash: hashToken(token) };
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** Random text of small letters and digits, five bits each, for names in which capitals do not count. */
export const newNamePart = (length: number): string =>
  Array.from(randomBytes(length), (byte) => BASE32[byte % 32]).join('');
