import { createHmac, timingSafeEqual } from 'node:crypto';

/** Separate keys for separate purposes, all from the one configured secret. */
export interface SessionKeys {
  loginState: Uint8Array;
  csrf: Uint8Array;
  connectorSignIn: Uint8Array;
  gitConnect: Uint8Array;
  preview: Uint8Array;
}
export const deriveKeys = (secret: string): SessionKeys => ({
  loginState: createHmac('sha256', secret).update('yoke/login-state').digest(),
  csrf: createHmac('sha256', secret).update('yoke/csrf').digest(),
  connectorSignIn: createHmac('sha256', secret).update('yoke/connector-sign-in').digest(),
  gitConnect: createHmac('sha256', secret).update('yoke/git-connect').digest(),
  preview: createHmac('sha256', secret).update('yoke/preview').digest(),
});

/**
 * The PKCE verifier of a sign-in to a connector. It follows from the state and a key of the api, so it
 * is stored nowhere, and neither the browser nor the database is enough to use a code.
 */
export const connectorSignInVerifier = (keys: SessionKeys, state: string): string =>
  createHmac('sha256', keys.connectorSignIn).update(state).digest('base64url');

/** The same for connecting a git account. */
export const gitConnectVerifier = (keys: SessionKeys, state: string): string =>
  createHmac('sha256', keys.gitConnect).update(state).digest('base64url');

/** Bound to one web session, so a token from another session or an earlier sign-in is worthless. */
export const csrfToken = (keys: SessionKeys, webSessionId: string): string =>
  createHmac('sha256', keys.csrf).update(webSessionId).digest('base64url');

export function csrfMatches(keys: SessionKeys, webSessionId: string, given: unknown): boolean {
  if (typeof given !== 'string') return false;
  const expected = Buffer.from(csrfToken(keys, webSessionId));
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
