import { randomBytes } from 'node:crypto';
import type { CookieSerializeOptions } from '@fastify/cookie';
import { type ErrorCode, type SignInErrorReason, Slug } from '@yoke/contracts';
import {
  acceptInvitations,
  createWebSession,
  findOrCreateUser,
  listUserOrganizations,
  revokeWebSession,
} from '@yoke/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditUserAction } from '../audit.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError } from '../http/errors.ts';
import { parse } from '../http/validation.ts';
import { requireAuthentication, SESSION_COOKIE, signedIn } from './authenticate.ts';
import type { SessionKeys } from './keys.ts';
import { LOGIN_STATE_SECONDS, openLoginState, sealLoginState } from './login-state.ts';
import { OidcClient, SignInRejectedError } from './oidc.ts';
import { isLocalPath } from './return-to.ts';

const LOGIN_COOKIE = 'yoke_login';

const LoginQuery = z.object({
  org: Slug.optional(),
  returnTo: z.string().max(2_000).refine(isLocalPath, 'must be a path on this site').default('/'),
});
const CallbackQuery = z.object({
  state: z.string().min(1),
  code: z.string().min(1).optional(),
  error: z.string().optional(),
});

const random = () => randomBytes(32).toString('base64url');

/** A sign-in that ended early. Browsers get a page about `reason`, API clients the error envelope. */
class SignInFailedError extends ApiError {
  readonly reason: SignInErrorReason;
  constructor(
    reason: SignInErrorReason,
    code: ErrorCode = 'unauthenticated',
    message = 'sign-in failed, please try again',
  ) {
    super(code, message);
    this.reason = reason;
  }
}

const wantsJson = ({ headers: { accept = '' } }: FastifyRequest) =>
  accept.includes('application/json') && !accept.includes('text/html');

const errorPage = (reason: SignInErrorReason) => `/sign-in/error?reason=${reason}`;

/** Runs one step of a sign-in, which a person follows in the browser: they never see raw JSON. */
const signInStep =
  (step: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
  async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    try {
      return await step(request, reply);
    } catch (error) {
      const refused = error instanceof SignInFailedError;
      if (refused) request.log.warn({ reason: error.reason }, 'sign-in refused');
      if (wantsJson(request) || (error instanceof ApiError && !refused)) throw error;
      if (!refused) request.log.error({ err: error }, 'sign-in failed');
      return reply.redirect(errorPage(refused ? error.reason : 'unexpected'));
    }
  };

export function registerAuthRoutes(app: FastifyInstance, deps: ApiDependencies, keys: SessionKeys): void {
  const { config, db, clock } = deps;
  const oidc = new OidcClient({
    issuer: config.OIDC_ISSUER.replace(/\/$/, ''),
    internalUrl: config.OIDC_INTERNAL_URL?.replace(/\/$/, ''),
    clientId: config.OIDC_CLIENT_ID,
    clientSecret: config.OIDC_CLIENT_SECRET,
    redirectUri: new URL('/auth/callback', config.YOKE_PUBLIC_URL).href,
    clock,
  });
  const cookie = (path: string): CookieSerializeOptions => ({
    path,
    httpOnly: true,
    sameSite: 'lax',
    secure: config.YOKE_ENV !== 'development',
  });

  /** Anything but a refusal means that the provider did not do its part. */
  const unavailable = (request: FastifyRequest, error: unknown) => {
    request.log.error({ err: error }, 'the identity provider did not answer');
    return new SignInFailedError(
      'provider_unavailable',
      'internal',
      'the identity provider cannot be reached',
    );
  };

  app.get(
    '/auth/login',
    signInStep(async (request, reply) => {
      const { org, returnTo } = parse(LoginQuery, request.query);
      const login = {
        state: random(),
        nonce: random(),
        verifier: random(),
        returnTo,
        ...(org !== undefined && { organizationSlug: org }),
      };
      const url = await oidc.authorizationUrl(login).catch((error: unknown) => {
        throw unavailable(request, error);
      });
      return reply
        .header('cache-control', 'no-store')
        .setCookie(LOGIN_COOKIE, await sealLoginState(login, keys.loginState, clock), {
          ...cookie('/auth'),
          maxAge: LOGIN_STATE_SECONDS,
        })
        .redirect(url);
    }),
  );

  app.get(
    '/auth/callback',
    signInStep(async (request, reply) => {
      // One attempt per sign-in, whatever its outcome.
      reply.header('cache-control', 'no-store').clearCookie(LOGIN_COOKIE, cookie('/auth'));
      const callback = CallbackQuery.safeParse(request.query);
      if (!callback.success) throw new SignInFailedError('invalid_state');
      const query = callback.data;
      const login = await openLoginState(request.cookies[LOGIN_COOKIE], keys.loginState, clock);
      if (!login) throw new SignInFailedError('expired');
      if (login.state !== query.state) throw new SignInFailedError('invalid_state');
      if (query.code === undefined) throw new SignInFailedError('provider_refused');
      const identity = await oidc.redeem({ code: query.code, ...login }).catch((error: unknown) => {
        if (!(error instanceof SignInRejectedError)) throw unavailable(request, error);
        request.log.warn({ detail: error.message }, 'the identity was not accepted');
        throw new SignInFailedError('provider_refused');
      });
      const user = await findOrCreateUser(db, identity);
      if (!user.ok) {
        throw user.error === 'email_taken'
          ? new SignInFailedError(
              'email_taken',
              'conflict',
              'this email address already belongs to another sign-in',
            )
          : new SignInFailedError('account_disabled', 'forbidden', 'this account is disabled');
      }

      if (identity.emailVerified) {
        const invited = { userId: user.value.id, email: identity.email, now: clock.now() };
        for (const { invitationId, role, organizationId } of await acceptInvitations(db, invited)) {
          await auditUserAction(db, clock, {
            organizationId,
            userId: user.value.id,
            action: 'invitation.accept',
            target: { type: 'invitation', id: invitationId },
            detail: { role },
          });
        }
      }

      const organizations = await listUserOrganizations(db, user.value.id);
      const active = organizations.find(({ slug }) => slug === login.organizationSlug) ?? organizations[0];
      const { id, token } = await createWebSession(db, {
        userId: user.value.id,
        activeOrganizationId: active?.id ?? null,
        expiresAt: new Date(clock.now().getTime() + config.YOKE_WEB_SESSION_TTL_SECONDS * 1000),
      });
      if (active) {
        await auditUserAction(db, clock, {
          organizationId: active.id,
          userId: user.value.id,
          action: 'auth.sign_in',
          target: { type: 'web_session', id },
          detail: { issuer: identity.issuer },
        });
      }
      return (
        reply
          .setCookie(SESSION_COOKIE, token, { ...cookie('/'), maxAge: config.YOKE_WEB_SESSION_TTL_SECONDS })
          // They are signed in, but there is nothing they could open yet.
          .redirect(active || wantsJson(request) ? login.returnTo : errorPage('no_organization'))
      );
    }),
  );

  app.register((scope, _options, done) => {
    requireAuthentication(scope, deps, keys);
    scope.post('/auth/logout', async (request, reply) => {
      const webSession = signedIn(request);
      await revokeWebSession(db, { webSessionId: webSession.id, now: clock.now() });
      const organizations = await listUserOrganizations(db, webSession.user.id);
      const active =
        organizations.find(({ id }) => id === webSession.activeOrganizationId) ?? organizations[0];
      if (active) {
        await auditUserAction(db, clock, {
          organizationId: active.id,
          userId: webSession.user.id,
          action: 'auth.sign_out',
          target: { type: 'web_session', id: webSession.id },
        });
      }
      return reply.clearCookie(SESSION_COOKIE, cookie('/')).code(204).send();
    });
    done();
  });
}
