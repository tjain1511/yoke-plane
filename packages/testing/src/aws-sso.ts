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
  /** Answers with 503 while it is set. */
  down: boolean;
  now: () => Date;
  close: () => Promise<void>;
}

const secret = (kind: string): string => `synthetic-sso-${kind}-${randomBytes(16).toString('hex')}`;

async function bodyOf(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString();
  return text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
}

export async function startFakeAwsSso(): Promise<FakeAwsSso> {
  const clients = new Map<string, string>();
  const codes = new Set<string>();
  /** The time at which each access token ends. */
  const accessTokens = new Map<string, number>();
  /** Each works once, as those of AWS may. */
  const refreshTokens = new Set<string>();

  const tokens = () => {
    const [accessToken, refreshToken] = [secret('access'), secret('refresh')];
    accessTokens.set(accessToken, sso.now().getTime() + HOUR_MS);
    refreshTokens.add(refreshToken);
    sso.issued.push(accessToken, refreshToken);
    return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: HOUR_MS / 1000 };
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
  server.listen(0, '127.0.0.1');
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
    down: false,
    now: () => new Date(),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
  return sso;
}
