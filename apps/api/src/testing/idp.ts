import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';

export interface TestUser {
  subject: string;
  email: string;
  name: string;
}

/** Changes the ID token of the next sign-in, to test what the api refuses. */
export interface TokenFault {
  claims?: JWTPayload;
  /** Signs with a key the provider does not publish. */
  unknownKey?: boolean;
}

export const TEST_CLIENT = { id: 'yoke-plane', secret: 'synthetic-client-secret' };

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
interface SigningKeys {
  published: PrivateKey;
  unknown: PrivateKey;
  jwks: object;
}

/** A minimal OpenID provider in this process: discovery, keys, authorize, token. */
export class TestIdp {
  user: TestUser;
  /** Tests that move the api's clock move this one too. */
  now = (): Date => new Date();
  fault: TokenFault = {};
  readonly url: string;
  readonly #issuer: string;
  readonly #close: () => Promise<void>;
  readonly #grants = new Map<string, URLSearchParams>();
  readonly #keys: SigningKeys;

  private constructor(
    issuer: string,
    url: string,
    user: TestUser,
    keys: SigningKeys,
    close: () => Promise<void>,
  ) {
    this.#issuer = issuer;
    this.url = url;
    this.user = user;
    this.#keys = keys;
    this.#close = close;
  }

  /** `issuer` is the public name; the provider really listens on `url`, as in Compose. */
  static async start(issuer: string, user: TestUser): Promise<TestIdp> {
    const [published, unknown] = await Promise.all([generateKeyPair('RS256'), generateKeyPair('RS256')]);
    const jwk = { ...(await exportJWK(published.publicKey)), kid: 'key-1', alg: 'RS256', use: 'sig' };
    const server = createServer((request, response) => {
      idp.handle(request, response).catch((error: unknown) => {
        response.writeHead(500).end(String(error));
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}${new URL(issuer).pathname}`;
    const keys = { published: published.privateKey, unknown: unknown.privateKey, jwks: { keys: [jwk] } };
    const idp = new TestIdp(issuer, url, user, keys, async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    });
    return idp;
  }

  close(): Promise<void> {
    return this.#close();
  }

  /** What the browser does at the provider: signs in and is sent back with a code. */
  authorize(authorizationUrl: string): URL {
    const { searchParams: query } = new URL(authorizationUrl);
    const code = randomUUID();
    this.#grants.set(code, query);
    const back = new URL(query.get('redirect_uri') ?? '');
    back.searchParams.set('code', code);
    back.searchParams.set('state', query.get('state') ?? '');
    return back;
  }

  async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = `http://${request.headers.host ?? ''}${request.url ?? ''}`.slice(this.url.length);
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    switch (path) {
      case '/.well-known/openid-configuration':
        json(200, {
          issuer: this.#issuer,
          authorization_endpoint: `${this.#issuer}/auth`,
          token_endpoint: `${this.#issuer}/token`,
          jwks_uri: `${this.#issuer}/keys`,
        });
        return;
      case '/keys':
        json(200, this.#keys.jwks);
        return;
      case '/token': {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const form = new URLSearchParams(Buffer.concat(chunks).toString());
        const idToken = await this.#redeem(form, request.headers.authorization);
        if (idToken === undefined) json(400, { error: 'invalid_grant' });
        else json(200, { access_token: 'unused', token_type: 'bearer', id_token: idToken });
        return;
      }
      default:
        json(404, {});
    }
  }

  async #redeem(form: URLSearchParams, authorization: string | undefined): Promise<string | undefined> {
    const code = form.get('code') ?? '';
    const grant = this.#grants.get(code);
    this.#grants.delete(code);
    const credentials = Buffer.from(`${TEST_CLIENT.id}:${TEST_CLIENT.secret}`).toString('base64');
    const challenge = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (
      !grant ||
      authorization !== `Basic ${credentials}` ||
      grant.get('code_challenge') !== challenge ||
      grant.get('redirect_uri') !== form.get('redirect_uri')
    ) {
      return undefined;
    }
    const { claims, unknownKey } = this.fault;
    this.fault = {};
    const now = Math.floor(this.now().getTime() / 1000);
    return new SignJWT({
      iss: this.#issuer,
      aud: TEST_CLIENT.id,
      sub: this.user.subject,
      iat: now,
      exp: now + 300,
      nonce: grant.get('nonce'),
      email: this.user.email,
      email_verified: true,
      name: this.user.name,
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
      .sign(unknownKey ? this.#keys.unknown : this.#keys.published);
  }
}
