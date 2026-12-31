import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Id, PreviewTarget, Timestamp } from '@yoke/contracts';
import { z } from 'zod';

/** Who sees which file, for how long. Nobody but the api can read or make one. */
export const PreviewClaims = z.object({
  organizationId: Id,
  sessionId: Id,
  userId: Id,
  /** The sign-in in which it was asked for. It ends with that. */
  webSessionId: Id,
  target: PreviewTarget,
  expiresAt: Timestamp,
});
export type PreviewClaims = z.infer<typeof PreviewClaims>;

const CIPHER = 'aes-256-gcm';
const NONCE = 12;
const TAG = 16;

/**
 * Encrypted and not only signed, because the page can read its own address and may tell others: then it
 * says nothing about the person, the session or the file.
 */
export function sealPreview(key: Uint8Array, claims: PreviewClaims): string {
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv(CIPHER, key, nonce);
  const sealed = Buffer.concat([cipher.update(JSON.stringify(claims)), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), sealed]).toString('base64url');
}

/** Undefined for one that this api did not make, or whose time is over. */
export function openPreview(key: Uint8Array, token: string, now: Date): PreviewClaims | undefined {
  const bytes = Buffer.from(token, 'base64url');
  if (bytes.length <= NONCE + TAG) return undefined;
  try {
    const decipher = createDecipheriv(CIPHER, key, bytes.subarray(0, NONCE));
    decipher.setAuthTag(bytes.subarray(NONCE, NONCE + TAG));
    const text = Buffer.concat([decipher.update(bytes.subarray(NONCE + TAG)), decipher.final()]);
    const claims = PreviewClaims.parse(JSON.parse(text.toString()));
    return new Date(claims.expiresAt) > now ? claims : undefined;
  } catch {
    return undefined;
  }
}
