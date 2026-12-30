import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { SignatureScheme } from '@yoke/contracts';

/** How far the time in a signature may be from now, in both directions. */
export const SIGNATURE_WINDOW_SECONDS = 300;
export const YOKE_SIGNATURE_HEADER = 'yoke-signature';
export const GITHUB_SIGNATURE_HEADER = 'x-hub-signature-256';

export const newSigningSecret = (): string => `whsec_${randomBytes(32).toString('base64url')}`;

const hmac = (secret: string, ...parts: (string | Uint8Array)[]): Buffer => {
  const mac = createHmac('sha256', secret);
  for (const part of parts) mac.update(part);
  return mac.digest();
};

/** The value of `Yoke-Signature` for a body sent at `now`. */
export function signBody(secret: string, body: string | Uint8Array, now: Date): string {
  const time = String(Math.floor(now.getTime() / 1000));
  return `t=${time},v1=${hmac(secret, `${time}.`, body).toString('hex')}`;
}

/** The value of `X-Hub-Signature-256` for a body. */
export const signGithubBody = (secret: string, body: string | Uint8Array): string =>
  `sha256=${hmac(secret, body).toString('hex')}`;

export type SignatureCheck =
  /** `signed` identifies what was signed, whatever headers came with it. */
  { ok: true; signed: string } | { ok: false; reason: 'missing' | 'malformed' | 'wrong' | 'stale' };

const YOKE_HEADER = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/;
const GITHUB_HEADER = /^sha256=([0-9a-f]{64})$/;

/**
 * Checks a signature against every secret that is valid now, in constant time. The time is only
 * looked at when the signature is right: before that it is just something the sender claims.
 */
export function verifySignature(
  scheme: SignatureScheme,
  { header, body, secrets, now }: { header: unknown; body: Uint8Array; secrets: string[]; now: Date },
): SignatureCheck {
  if (typeof header !== 'string' || header === '') return { ok: false, reason: 'missing' };
  const match = (scheme === 'github' ? GITHUB_HEADER : YOKE_HEADER).exec(header);
  const signature = match?.at(-1);
  if (!match || signature === undefined) return { ok: false, reason: 'malformed' };
  const time = scheme === 'github' ? undefined : (match[1] ?? '');
  const given = Buffer.from(signature, 'hex');
  let right = false;
  for (const secret of secrets) {
    const expected = time === undefined ? hmac(secret, body) : hmac(secret, `${time}.`, body);
    // Every secret is tried, so the time it takes does not say which one matched.
    if (timingSafeEqual(expected, given)) right = true;
  }
  if (!right) return { ok: false, reason: 'wrong' };
  if (time !== undefined && Math.abs(now.getTime() / 1000 - Number(time)) > SIGNATURE_WINDOW_SECONDS) {
    return { ok: false, reason: 'stale' };
  }
  const signed = createHash('sha256');
  if (time !== undefined) signed.update(`${time}.`);
  return { ok: true, signed: signed.update(body).digest('hex') };
}
