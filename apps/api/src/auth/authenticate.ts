import type { Me } from '@yoke/contracts';
import { type ApiToken, findWebSession, type WebSession } from '@yoke/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from '../http/errors.ts';
import { authenticateToken, currentApiToken, type TokenDeps } from './api-token.ts';
import { csrfMatches, type SessionKeys } from './keys.ts';

export const SESSION_COOKIE = 'yoke_session';

interface Base {
  /** Who acts. For a service token, its own identity. */
  user: Me['user'];
  /** Whether the cookie or token still works. For streams that stay open. */
  stillValid: () => Promise<boolean>;
}
/** The browser or the API token behind a request. */
export type Authentication =
  (Base & { kind: 'browser'; webSession: WebSession }) | (Base & { kind: 'token'; apiToken: ApiToken });

declare module 'fastify' {
  interface FastifyRequest {
    authentication: Authentication | null;
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The credential of `Authorization: Bearer`, or undefined without that header. */
export function bearerToken({ headers }: FastifyRequest): string | undefined {
  const { authorization } = headers;
  if (authorization === undefined) return undefined;
  const token = /^bearer +(\S+)$/i.exec(authorization)?.[1];
  if (token === undefined) throw new ApiError('unauthenticated', 'send Authorization: Bearer <API token>');
  return token;
}

export async function tokenAuthentication(deps: TokenDeps, raw: string): Promise<Authentication> {
  const apiToken = await authenticateToken(deps, raw);
  return {
    kind: 'token',
    user: apiToken.user,
    apiToken,
    stillValid: async () => (await currentApiToken(deps, raw)) !== undefined,
  };
}

/**
 * Requires a valid API token or session cookie on every route of `scope`. A browser also needs a CSRF
 * token on unsafe routes. A request with a token never falls back to its cookie.
 */
export function requireAuthentication(scope: FastifyInstance, deps: TokenDeps, keys: SessionKeys): void {
  const { db, clock } = deps;
  scope.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const bearer = bearerToken(request);
    if (bearer !== undefined) {
      request.authentication = await tokenAuthentication(deps, bearer);
      return;
    }
    const token = request.cookies[SESSION_COOKIE];
    const find = async () =>
      token === undefined ? undefined : await findWebSession(db, { token, now: clock.now() });
    const webSession = await find();
    if (!webSession) throw new ApiError('unauthenticated', 'sign in to continue');
    if (
      !SAFE_METHODS.has(request.method) &&
      !csrfMatches(keys, webSession.id, request.headers['x-csrf-token'])
    ) {
      throw new ApiError('csrf_failed', 'the x-csrf-token header is missing or wrong');
    }
    request.authentication = {
      kind: 'browser',
      user: webSession.user,
      webSession,
      stillValid: async () => (await find()) !== undefined,
    };
  });
}

export function authenticated(request: FastifyRequest): Authentication {
  if (!request.authentication) throw new Error('route is not behind requireAuthentication');
  return request.authentication;
}

/** For what only a person at a browser may do, such as making tokens. */
export function signedIn(request: FastifyRequest): WebSession {
  const authentication = authenticated(request);
  if (authentication.kind === 'browser') return authentication.webSession;
  throw new ApiError('forbidden', 'this is not available to API tokens; sign in with a browser');
}
