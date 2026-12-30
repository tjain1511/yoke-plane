import type { IdentityIssuer } from '@yoke/secrets';
import type { FastifyInstance } from 'fastify';

/** Where the issuer of this installation is, below its public address. Behind it are the two routes below. */
export const IDENTITY_PATH = '/api/v1/identity';

export const identityIssuerUrl = ({ YOKE_PUBLIC_URL }: { YOKE_PUBLIC_URL: string }): string =>
  `${YOKE_PUBLIC_URL.replace(/\/+$/, '')}${IDENTITY_PATH}`;

/**
 * What a service needs to check an identity token of this installation: OpenID Connect discovery. Public
 * by nature, so nobody has to sign in.
 */
export function registerIdentityRoutes(app: FastifyInstance, identity: IdentityIssuer): void {
  app.get(`${IDENTITY_PATH}/.well-known/openid-configuration`, (_request, reply) => {
    void reply.header('cache-control', 'public, max-age=300');
    return {
      issuer: identity.issuer,
      jwks_uri: `${identity.issuer}/keys`,
      response_types_supported: ['id_token'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      claims_supported: ['iss', 'sub', 'aud', 'exp', 'iat', 'nbf', 'jti'],
    };
  });
  app.get(`${IDENTITY_PATH}/keys`, async (_request, reply) => {
    void reply.header('cache-control', 'public, max-age=300');
    return { keys: await identity.publicKeys() };
  });
}
