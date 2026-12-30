import { z } from 'zod';

/** One person's sign-in, as the secret store keeps it. Never put any of it anywhere else. */
export const OAuthGrant = z.object({
  v: z.literal(1),
  /** Whose tokens they are. They are never sent to another server or for another client. */
  issuer: z.string(),
  clientId: z.string(),
  accessToken: z.string().min(1),
  refreshToken: z.string().nullable(),
  /** Null when the server did not say. */
  expiresAt: z.iso.datetime().nullable(),
  /** When the refresh token ends. Missing when the server did not say. */
  refreshExpiresAt: z.iso.datetime().optional(),
  scopes: z.array(z.string()),
});
export type OAuthGrant = z.infer<typeof OAuthGrant>;

/** Undefined for a value that is something else. */
export function parseGrant(value: string): OAuthGrant | undefined {
  try {
    return OAuthGrant.parse(JSON.parse(value));
  } catch {
    return undefined;
  }
}

/** A token is renewed this long before its end, so that it does not end on its way. */
const MARGIN_MS = 30_000;

export const isExpired = ({ expiresAt }: Pick<OAuthGrant, 'expiresAt'>, now: Date): boolean =>
  expiresAt !== null && new Date(expiresAt).getTime() - MARGIN_MS <= now.getTime();
