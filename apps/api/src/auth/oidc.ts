import { createHash } from 'node:crypto';
import type { OidcIdentity } from '@yoke/db';
import type { Clock } from '@yoke/domain';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { z } from 'zod';

const TIMEOUT_MS = 10_000;
/** Signatures by a public key only. `none` and shared-secret algorithms must never be accepted. */
const ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'ES256', 'ES384', 'EdDSA'];
const CLOCK_TOLERANCE_SECONDS = 30;

const Metadata = z.object({
  issuer: z.string(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  jwks_uri: z.url(),
});
type Metadata = z.infer<typeof Metadata>;

const Claims = z.object({
  sub: z.string().min(1),
  nonce: z.string(),
  azp: z.string().optional(),
  email: z.email(),
  email_verified: z.boolean().optional(),
  name: z.string().optional(),
});

/** The provider answered, but the sign-in is not acceptable. The message says why, for the log. */
export class SignInRejectedError extends Error {
  override readonly name = 'SignInRejectedError';
}

export interface OidcOptions {
  issuer: string;
  internalUrl: string | undefined;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  clock: Clock;
}

/** The relying party of an OpenID Connect authorization-code flow with PKCE. */
export class OidcClient {
  readonly #options: OidcOptions;
  #provider: Promise<{ metadata: Metadata; keys: ReturnType<typeof createRemoteJWKSet> }> | undefined;

  constructor(options: OidcOptions) {
    this.#options = options;
  }

  async authorizationUrl(input: { state: string; nonce: string; verifier: string }): Promise<string> {
    const { metadata } = await this.#discover();
    const url = new URL(metadata.authorization_endpoint);
    const parameters = {
      response_type: 'code',
      client_id: this.#options.clientId,
      redirect_uri: this.#options.redirectUri,
      scope: 'openid email profile',
      state: input.state,
      nonce: input.nonce,
      code_challenge: createHash('sha256').update(input.verifier).digest('base64url'),
      code_challenge_method: 'S256',
    };
    for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
    return url.href;
  }

  /** Exchanges the code and verifies the ID token: signature, issuer, audience, expiry and nonce. */
  async redeem(input: { code: string; verifier: string; nonce: string }): Promise<OidcIdentity> {
    const { issuer, clientId, clientSecret, redirectUri, clock } = this.#options;
    const { metadata, keys } = await this.#discover();
    const credentials = `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`;
    const response = await fetch(this.#reachable(metadata.token_endpoint), {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(credentials).toString('base64')}` },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: input.code,
        redirect_uri: redirectUri,
        code_verifier: input.verifier,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status >= 500) throw new Error(`token endpoint answered ${String(response.status)}`);
    if (!response.ok) throw new SignInRejectedError(`code refused with ${String(response.status)}`);
    const { id_token: idToken } = z.object({ id_token: z.string() }).parse(await response.json());

    let payload: unknown;
    try {
      ({ payload } = await jwtVerify(idToken, keys, {
        issuer,
        audience: clientId,
        algorithms: ALGORITHMS,
        requiredClaims: ['exp', 'iat', 'sub'],
        currentDate: clock.now(),
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      }));
    } catch (error) {
      if (error instanceof errors.JOSEError && !(error instanceof errors.JWKSTimeout)) {
        throw new SignInRejectedError(`ID token refused: ${error.code}`);
      }
      throw error;
    }
    const claims = Claims.safeParse(payload);
    if (!claims.success) throw new SignInRejectedError('ID token lacks a required claim');
    const { sub, nonce, azp, email, email_verified: emailVerified, name } = claims.data;
    if (nonce !== input.nonce) throw new SignInRejectedError('nonce does not match');
    if (azp !== undefined && azp !== clientId) throw new SignInRejectedError('issued to another client');
    if (emailVerified === false) throw new SignInRejectedError('email address is not verified');
    return {
      issuer,
      subject: sub,
      email,
      displayName: name ?? email,
      emailVerified: emailVerified === true,
    };
  }

  /** Provider metadata names public addresses. This process may have to use another one. */
  #reachable(url: string): string {
    const { issuer, internalUrl } = this.#options;
    return internalUrl !== undefined && url.startsWith(issuer) ? internalUrl + url.slice(issuer.length) : url;
  }

  #discover() {
    this.#provider ??= this.#load().catch((error: unknown) => {
      // The next sign-in tries again.
      this.#provider = undefined;
      throw error;
    });
    return this.#provider;
  }

  async #load() {
    const { issuer } = this.#options;
    const url = this.#reachable(`${issuer}/.well-known/openid-configuration`);
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`OIDC discovery answered ${String(response.status)}`);
    const metadata = Metadata.parse(await response.json());
    if (metadata.issuer !== issuer) throw new Error(`OIDC discovery names issuer ${metadata.issuer}`);
    return { metadata, keys: createRemoteJWKSet(new URL(this.#reachable(metadata.jwks_uri))) };
  }
}
