import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

const HOUR_MS = 3_600_000;

/** The calls of AWS IAM Identity Center that the product makes, sign-in and portal, on a localhost port. */
export interface FakeAwsSso {
  url: string;
  /** What the person in the browser does with the code. */
  decision: 'waits' | 'confirms' | 'denies';
  /** Asked too often: the next poll is told to slow down. */
  hurried: boolean;
  /** Whom each account lets in, by the names of their permission sets. */
  accounts: Record<string, { name: string; roles: string[] }>;
  /** How long keys work. A permission set decides it, not the one who asks. */
  keySeconds: number;
  /** Every request as `POST /token`, with its grant type. */
  requests: string[];
  /** Every token and key that was given out. */
  issued: string[];
  /** Ends every login at once, as an administrator of AWS can. */
  signOutEverybody: () => void;
  /** Whether logins come with a token to renew them. Without, they end after an hour. */
  renews: boolean;
  /** What every renewal is refused with, while it is set. */
  refusal: string | null;
  /** Answers with 503 while it is set. */
  down: boolean;
  now: () => Date;
  close: () => Promise<void>;
}

async function bodyOf(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString();
  return text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
}

/** `mark` is in everything that it gives out, for a search of what was kept or logged. */
export async function startFakeAwsSso({
  host = '127.0.0.1',
  port = 0,
  mark = '',
}: { host?: string; port?: number; mark?: string } = {}): Promise<FakeAwsSso> {
  const secret = (kind: string): string => `synthetic-sso-${mark}-${kind}-${randomBytes(16).toString('hex')}`;
  const clients = new Map<string, string>();
  const codes = new Set<string>();
  /** The time at which each access token ends. */
  const accessTokens = new Map<string, number>();
  /** Each works once, as those of AWS may. */
  const refreshTokens = new Set<string>();

  const tokens = () => {
    const [accessToken, refreshToken] = [secret('access'), secret('refresh')];
    accessTokens.set(accessToken, sso.now().getTime() + HOUR_MS);
    sso.issued.push(accessToken, refreshToken);
    const answer = { accessToken, tokenType: 'Bearer', expiresIn: HOUR_MS / 1000 };
    if (!sso.renews) return answer;
    refreshTokens.add(refreshToken);
    return { ...answer, refreshToken };
  };
  type Answer = [status: number, body: object];
  const refuse = (error: string, status = 400): Answer => [status, { error, error_description: 'synthetic' }];

  function oidc(path: string, body: Record<string, unknown>): Answer {
    if (path === '/client/register') {
      const [clientId, clientSecret] = [secret('client'), secret('client-secret')];
      clients.set(clientId, clientSecret);
      sso.issued.push(clientSecret);
      return [200, { clientId, clientSecret, clientSecretExpiresAt: 0 }];
    }
    if (clients.get(String(body['clientId'])) !== body['clientSecret']) return refuse('invalid_client', 401);
    if (path === '/device_authorization') {
      if (!String(body['startUrl']).includes('awsapps.com')) return refuse('invalid_request');
      const deviceCode = secret('device');
      codes.add(deviceCode);
      sso.issued.push(deviceCode);
      const verificationUri = 'https://device.sso.eu-west-1.amazonaws.com/';
      return [
        200,
        {
          ...{ deviceCode, userCode: 'ABCD-EFGH', verificationUri, expiresIn: 600, interval: 1 },
          verificationUriComplete: `${verificationUri}?user_code=ABCD-EFGH`,
        },
      ];
    }
    if (body['grantType'] === 'refresh_token') {
      if (sso.refusal !== null) return refuse(sso.refusal);
      return refreshTokens.delete(String(body['refreshToken'])) ? [200, tokens()] : refuse('invalid_grant');
    }
    const code = String(body['deviceCode']);
    if (!codes.has(code)) return refuse('expired_token');
    if (sso.hurried) {
      sso.hurried = false;
      return refuse('slow_down');
    }
    if (sso.decision === 'waits') return refuse('authorization_pending');
    codes.delete(code);
    return sso.decision === 'confirms' ? [200, tokens()] : refuse('access_denied');
  }

  function portal(url: URL, bearer: string): Answer {
    if ((accessTokens.get(bearer) ?? 0) <= sso.now().getTime()) return [401, { message: 'synthetic' }];
    if (url.pathname === '/logout') {
      accessTokens.delete(bearer);
      return [200, {}];
    }
    if (url.pathname === '/assignment/accounts') {
      const all = Object.entries(sso.accounts).map(([accountId, { name }]) => ({
        accountId,
        accountName: name,
        emailAddress: 'synthetic@example.test',
      }));
      // One on a page, so that nobody forgets the others.
      const at = Number(url.searchParams.get('next_token') ?? 0);
      const more = at + 1 < all.length;
      return [200, { accountList: all.slice(at, at + 1), nextToken: more ? String(at + 1) : null }];
    }
    const accountId = url.searchParams.get('account_id') ?? '';
    const roles = sso.accounts[accountId]?.roles;
    if (!roles) return [403, { message: 'No access' }];
    if (url.pathname === '/assignment/roles') {
      return [200, { roleList: roles.map((roleName) => ({ roleName, accountId })) }];
    }
    if (!roles.includes(url.searchParams.get('role_name') ?? '')) return [403, { message: 'No access' }];
    const roleCredentials = {
      accessKeyId: `ASIA${randomBytes(8).toString('hex').toUpperCase()}`,
      secretAccessKey: secret('key'),
      sessionToken: secret('session'),
      expiration: sso.now().getTime() + sso.keySeconds * 1000,
    };
    sso.issued.push(roleCredentials.secretAccessKey, roleCredentials.sessionToken);
    return [200, { roleCredentials }];
  }

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://sso');
      const bearer = request.headers['x-amz-sso_bearer_token'];
      const body = await bodyOf(request);
      const grant =
        typeof body['grantType'] === 'string' ? ` ${body['grantType'].split(':').at(-1) ?? ''}` : '';
      sso.requests.push(`${request.method ?? ''} ${url.pathname}${grant}`);
      const [status, answer]: Answer = sso.down
        ? [503, {}]
        : typeof bearer === 'string'
          ? portal(url, bearer)
          : oidc(url.pathname, body);
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    })();
  });
  server.listen(port, host);
  await once(server, 'listening');
  const sso: FakeAwsSso = {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    decision: 'waits',
    hurried: false,
    accounts: {
      '111122223333': { name: 'Staging', roles: ['ReadOnly', 'Deploy'] },
      '444455556666': { name: 'Production', roles: ['ReadOnly'] },
    },
    keySeconds: 3_600,
    requests: [],
    issued: [],
    signOutEverybody: () => {
      accessTokens.clear();
      refreshTokens.clear();
    },
    renews: true,
    refusal: null,
    down: false,
    now: () => new Date(),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
  return sso;
}
