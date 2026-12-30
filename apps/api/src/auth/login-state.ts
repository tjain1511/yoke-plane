import type { Clock } from '@yoke/domain';
import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';

/** What a sign-in has to remember until the browser returns from the identity provider. */
const LoginState = z.object({
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  returnTo: z.string(),
  organizationSlug: z.string().optional(),
});
export type LoginState = z.infer<typeof LoginState>;

export const LOGIN_STATE_SECONDS = 600;
const AUDIENCE = 'yoke/login-state';

/** Kept in a short-lived HTTP-only cookie, signed so that only this api can have written it. */
export function sealLoginState(state: LoginState, key: Uint8Array, clock: Clock): Promise<string> {
  const now = Math.floor(clock.now().getTime() / 1000);
  return new SignJWT({ ...state })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience(AUDIENCE)
    .setExpirationTime(now + LOGIN_STATE_SECONDS)
    .sign(key);
}

/** Undefined when the cookie is missing, altered or too old. */
export async function openLoginState(
  sealed: string | undefined,
  key: Uint8Array,
  clock: Clock,
): Promise<LoginState | undefined> {
  if (sealed === undefined) return undefined;
  try {
    const options = { algorithms: ['HS256'], audience: AUDIENCE, currentDate: clock.now() };
    return LoginState.parse((await jwtVerify(sealed, key, options)).payload);
  } catch {
    return undefined;
  }
}
