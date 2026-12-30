import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CredentialsKind, CredentialsResult } from '@yoke/contracts';

export type CredentialsAnswer = CredentialsResult['result'];

export interface CredentialEndpointOptions {
  /** Whether to serve keys for AWS SDKs too. */
  aws: boolean;
  /** Asks the control plane. Never rejects. */
  ask: (kind: CredentialsKind) => Promise<CredentialsAnswer>;
  /** Requests that are answered at once, and those that are added every second after that. */
  limits?: { burst: number; perSecond: number };
}

export interface CredentialEndpoint {
  /** What the processes of the turn need to find it. */
  env: Record<string, string>;
  /** Knowing it is enough to read every value. */
  token: string;
  close: () => void;
}

const DEFAULT_LIMITS = { burst: 20, perSecond: 1 };
const PATHS: Partial<Record<string, CredentialsKind>> = {
  '/v1/environment': 'environment',
  '/v1/aws': 'aws',
};

/**
 * Serves the current values of a session's secret bindings to the processes of one turn, on a port of
 * its own that only this machine reaches. It keeps nothing: every answer comes from the control plane.
 */
export async function openCredentialEndpoint({
  aws,
  ask,
  limits: { burst, perSecond } = DEFAULT_LIMITS,
}: CredentialEndpointOptions): Promise<CredentialEndpoint> {
  const token = randomBytes(32).toString('base64url');
  const running = new Map<CredentialsKind, Promise<CredentialsAnswer>>();
  let left = burst;
  let countedAt = performance.now();
  const allowed = (): boolean => {
    const now = performance.now();
    left = Math.min(burst, left + ((now - countedAt) / 1000) * perSecond);
    countedAt = now;
    if (left < 1) return false;
    left -= 1;
    return true;
  };
  /** Processes that ask at the same time share an answer. */
  const askOnce = (kind: CredentialsKind): Promise<CredentialsAnswer> => {
    const answer =
      running.get(kind) ??
      ask(kind).finally(() => {
        running.delete(kind);
      });
    running.set(kind, answer);
    return answer;
  };

  const server = createServer((request, response) => {
    // Nobody sends a body, and one must not keep the connection busy.
    request.resume();
    // AWS SDKs send the token alone.
    const presented = (request.headers.authorization ?? '').replace(/^Bearer /, '');
    const kind = PATHS[request.url ?? ''];
    if (!sameText(presented, token)) {
      refuse(response, 401, 'the token is missing or wrong');
    } else if (kind === undefined || (kind === 'aws' && !aws)) {
      refuse(response, 404, 'nothing is here');
    } else if (request.method !== 'GET') {
      refuse(response, 405, 'only GET is supported');
    } else if (!allowed()) {
      refuse(response, 429, 'too many requests', { 'retry-after': '1' });
    } else {
      void askOnce(kind).then((answer) => {
        if (!answer.ok) refuse(response, 503, answer.error);
        else reply(response, 200, kind === 'aws' ? forAwsSdk(answer) : withoutOk(answer));
      });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/v1`;
  return {
    token,
    env: {
      YOKE_CREDENTIALS_URL: `${base}/environment`,
      YOKE_CREDENTIALS_TOKEN: token,
      ...(aws && {
        AWS_CONTAINER_CREDENTIALS_FULL_URI: `${base}/aws`,
        AWS_CONTAINER_AUTHORIZATION_TOKEN: token,
      }),
    },
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

type Values = Extract<CredentialsAnswer, { ok: true }>;

const withoutOk = ({ values, expiresAt }: Values) => ({ values, expiresAt });

/** The answer of the container credentials endpoint that AWS SDKs know from ECS and EKS. */
const forAwsSdk = ({ values, expiresAt }: Values) => ({
  AccessKeyId: values['AWS_ACCESS_KEY_ID'],
  SecretAccessKey: values['AWS_SECRET_ACCESS_KEY'],
  Token: values['AWS_SESSION_TOKEN'],
  ...(expiresAt !== null && { Expiration: expiresAt }),
});

function reply(response: ServerResponse, status: number, body: object, headers: object = {}): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  response.end(JSON.stringify(body));
}

const refuse = (response: ServerResponse, status: number, error: string, headers: object = {}): void => {
  reply(response, status, { error }, headers);
};

function sameText(a: string, b: string): boolean {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}
