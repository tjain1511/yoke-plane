import { OutboundError, type OutboundFetch } from '@yoke/config/outbound';
import type { AwsSignInAnswer } from '@yoke/domain';
import { z } from 'zod';
import { SourceError } from './errors.ts';
import type { SourceValues } from './source.ts';

/** What the secret store holds while a person signs in, and after it. */
const Client = { region: z.string(), clientId: z.string(), clientSecret: z.string() };
export const PendingAwsLogin = z.strictObject({ ...Client, deviceCode: z.string() });
export type PendingAwsLogin = z.infer<typeof PendingAwsLogin>;
export const AwsLogin = z.strictObject({
  ...Client,
  accessToken: z.string(),
  /** Without one the login ends with its access token. */
  refreshToken: z.string().optional(),
});
export type AwsLogin = z.infer<typeof AwsLogin>;

/** AWS does not take the login any more. Only a person can mend that. */
export class AwsSignedOutError extends SourceError {}
export const AWS_SIGNED_OUT = 'its sign-in to AWS has ended; somebody has to sign in again';

export interface AwsSsoDeps {
  /** Has to limit size and time. */
  fetch: OutboundFetch;
  signal: AbortSignal;
  /** Instead of the addresses of AWS. Only the operator can set it. */
  endpoint?: string | undefined;
}

/** What the person has to do. */
export interface AwsDeviceCode {
  login: PendingAwsLogin;
  userCode: string;
  verificationUri: string;
  expiresInSeconds: number;
  pollSeconds: number;
}
export interface AwsTokens {
  login: AwsLogin;
  expiresInSeconds: number;
}

const Registration = z.object({ clientId: z.string(), clientSecret: z.string() });
const DeviceAuthorization = z.object({
  deviceCode: z.string(),
  userCode: z.string().max(50),
  verificationUri: z.url({ protocol: /^https?$/ }),
  verificationUriComplete: z.url({ protocol: /^https?$/ }).optional(),
  expiresIn: z.number().positive(),
  interval: z.number().int().positive().default(5),
});
const Token = z.object({
  accessToken: z.string(),
  refreshToken: z.string().optional(),
  expiresIn: z.number().positive(),
});
const Refusal = z.object({ error: z.string() });
const Accounts = z.object({
  accountList: z.array(z.object({ accountId: z.string(), accountName: z.string().optional() })),
  nextToken: z.string().nullish(),
});
const Roles = z.object({
  roleList: z.array(z.object({ roleName: z.string() })),
  nextToken: z.string().nullish(),
});
const RoleCredentials = z.object({
  roleCredentials: z.object({
    accessKeyId: z.string(),
    secretAccessKey: z.string(),
    sessionToken: z.string(),
    /** In milliseconds. */
    expiration: z.number(),
  }),
});

const CLIENT_NAME = 'yoke-plane';
/** The least that lets a login ask for accounts and their keys, and be renewed. */
const SCOPES = ['sso:account:access'];
const PAGE_SIZE = 100;
/** Nobody chooses from more. */
const MAX_PAGES = 20;

const hostOf = (service: string, region: string): string =>
  `https://${service}.${region}.amazonaws.com${region.startsWith('cn-') ? '.cn' : ''}`;

/** Refusals of a code that a person can do something about. */
const REFUSED_CODES: Partial<Record<string, string>> = {
  access_denied: 'the request was denied in AWS',
  expired_token: 'nobody confirmed the code in time',
};
/** AWS does not know the login any more, whatever the reason. */
const ENDED = ['invalid_grant', 'expired_token', 'access_denied', 'invalid_client', 'unauthorized_client'];

/**
 * IAM Identity Center as the AWS CLI uses it: a person signs in with a code in their own browser, and the
 * token of that login gives keys for the permission sets assigned to them.
 * https://docs.aws.amazon.com/singlesignon/latest/OIDCAPIReference and .../PortalAPIReference
 */
export function createAwsSso({ fetch, signal, endpoint }: AwsSsoDeps) {
  const ask = async (url: string, init: RequestInit): Promise<Response> => {
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal });
    } catch (error) {
      if (error instanceof OutboundError) throw new SourceError(`AWS did not answer: ${error.message}`);
      throw error;
    }
    if (response.status >= 500 || response.status === 429) {
      throw new SourceError('AWS cannot answer at the moment');
    }
    return response;
  };
  const oidc = (region: string, path: string, body: object) =>
    ask(`${endpoint ?? hostOf('oidc', region)}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  async function requestToken(
    { region, clientId, clientSecret }: Pick<AwsLogin, 'region' | 'clientId' | 'clientSecret'>,
    grant: { grantType: string; deviceCode?: string; refreshToken?: string },
  ): Promise<AwsTokens | { error: string }> {
    const response = await oidc(region, 'token', { clientId, clientSecret, ...grant });
    if (!response.ok) return { error: (await read(response, Refusal)).error };
    const { accessToken, refreshToken, expiresIn } = await read(response, Token);
    // A renewal may leave the refresh token out, and the old one stays good.
    const kept = refreshToken ?? grant.refreshToken;
    const tokens = { accessToken, ...(kept !== undefined && { refreshToken: kept }) };
    return { login: { region, clientId, clientSecret, ...tokens }, expiresInSeconds: expiresIn };
  }

  async function portal<T>(
    { region, accessToken }: AwsLogin,
    path: string,
    query: Record<string, string>,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const search = new URLSearchParams(query).toString();
    const response = await ask(`${endpoint ?? hostOf('portal.sso', region)}/${path}?${search}`, {
      headers: { 'x-amz-sso_bearer_token': accessToken },
    });
    if (response.status === 401) throw new AwsSignedOutError(AWS_SIGNED_OUT);
    if (response.status === 403 || response.status === 404) {
      throw new SourceError('whoever signed in may not use this account with this permission set');
    }
    if (!response.ok) throw new SourceError('AWS refused the request');
    return read(response, schema);
  }

  async function everyPage<T extends { nextToken?: string | null | undefined }>(
    load: (query: Record<string, string>) => Promise<T>,
  ): Promise<T[]> {
    const pages: T[] = [];
    let next: string | null | undefined;
    do {
      const page = await load({
        max_result: String(PAGE_SIZE),
        ...(next && { next_token: next }),
      });
      pages.push(page);
      next = page.nextToken;
    } while (next && pages.length < MAX_PAGES);
    return pages;
  }

  return {
    /** Asks for a code. `startUrl` says to whose access portal the person signs in. */
    async begin(region: string, startUrl: string): Promise<AwsDeviceCode> {
      const registered = await oidc(region, 'client/register', {
        clientName: CLIENT_NAME,
        clientType: 'public',
        scopes: SCOPES,
      });
      if (!registered.ok) throw new SourceError('AWS refused to register this installation');
      const { clientId, clientSecret } = await read(registered, Registration);
      const asked = await oidc(region, 'device_authorization', { clientId, clientSecret, startUrl });
      if (!asked.ok) {
        throw new SourceError('AWS does not know the access portal in this region; check its address');
      }
      const answer = await read(asked, DeviceAuthorization);
      return {
        login: { region, clientId, clientSecret, deviceCode: answer.deviceCode },
        userCode: answer.userCode,
        verificationUri: answer.verificationUriComplete ?? answer.verificationUri,
        expiresInSeconds: answer.expiresIn,
        pollSeconds: answer.interval,
      };
    },

    /** Whether the person is done. */
    async poll(
      pending: PendingAwsLogin,
    ): Promise<{ answer: Exclude<AwsSignInAnswer, { type: 'signed_in' }> } | AwsTokens> {
      const result = await requestToken(pending, {
        grantType: 'urn:ietf:params:oauth:grant-type:device_code',
        deviceCode: pending.deviceCode,
      });
      if (!('error' in result)) return result;
      if (result.error === 'authorization_pending') return { answer: { type: 'waiting' } };
      if (result.error === 'slow_down') return { answer: { type: 'slow_down' } };
      const problem = REFUSED_CODES[result.error] ?? 'AWS refused the sign-in';
      return { answer: { type: 'refused', problem } };
    },

    /** Rejects with an `AwsSignedOutError` when the login has ended for good. */
    async renew(login: AwsLogin): Promise<AwsTokens> {
      if (login.refreshToken === undefined) throw new AwsSignedOutError(AWS_SIGNED_OUT);
      const result = await requestToken(login, {
        grantType: 'refresh_token',
        refreshToken: login.refreshToken,
      });
      if (!('error' in result)) return result;
      if (ENDED.includes(result.error)) throw new AwsSignedOutError(AWS_SIGNED_OUT);
      throw new SourceError('AWS refused to renew the sign-in');
    },

    async accounts(login: AwsLogin): Promise<{ id: string; name: string }[]> {
      const pages = await everyPage((query) => portal(login, 'assignment/accounts', query, Accounts));
      return pages
        .flatMap(({ accountList }) => accountList)
        .map(({ accountId, accountName }) => ({ id: accountId, name: accountName ?? accountId }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async roles(login: AwsLogin, accountId: string): Promise<{ name: string }[]> {
      const pages = await everyPage((query) =>
        portal(login, 'assignment/roles', { account_id: accountId, ...query }, Roles),
      );
      return pages
        .flatMap(({ roleList }) => roleList)
        .map(({ roleName }) => ({ name: roleName }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    /** New keys. AWS alone decides how long they work: the permission set says it. */
    async keys(
      login: AwsLogin,
      { accountId, roleName }: { accountId: string; roleName: string },
    ): Promise<SourceValues & { expiresAt: Date }> {
      const query = { account_id: accountId, role_name: roleName };
      const { roleCredentials } = await portal(login, 'federation/credentials', query, RoleCredentials);
      return {
        values: {
          AWS_ACCESS_KEY_ID: roleCredentials.accessKeyId,
          AWS_SECRET_ACCESS_KEY: roleCredentials.secretAccessKey,
          AWS_SESSION_TOKEN: roleCredentials.sessionToken,
        },
        expiresAt: new Date(roleCredentials.expiration),
      };
    },

    /** Ends the login at AWS too. Keys that it gave work until their own end. */
    async signOut({ region, accessToken }: AwsLogin): Promise<void> {
      await ask(`${endpoint ?? hostOf('portal.sso', region)}/logout`, {
        method: 'POST',
        headers: { 'x-amz-sso_bearer_token': accessToken },
      });
    },
  };
}
export type AwsSso = ReturnType<typeof createAwsSso>;

async function read<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await response.json().catch(() => undefined);
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new SourceError('AWS answered something that is not expected');
  return parsed.data;
}
