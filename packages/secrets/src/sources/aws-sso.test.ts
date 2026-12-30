import { createOutboundFetch } from '@yoke/config/outbound';
import { type FakeAwsSso, startFakeAwsSso } from '@yoke/testing/aws-sso';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AwsSignedOutError, type AwsSso, type AwsTokens, createAwsSso } from './aws-sso.ts';

const PORTAL = 'https://example.awsapps.com/start';
let sso: FakeAwsSso;
let aws: AwsSso;
beforeEach(async () => {
  sso = await startFakeAwsSso();
  aws = createAwsSso({
    fetch: createOutboundFetch({ allowPrivate: true, timeoutMs: 2_000, maxResponseBytes: 100_000 }),
    signal: AbortSignal.timeout(10_000),
    endpoint: sso.url,
  });
});
afterEach(() => sso.close());

async function signIn(): Promise<AwsTokens> {
  const { login } = await aws.begin('eu-west-1', PORTAL);
  sso.decision = 'confirms';
  const result = await aws.poll(login);
  if (!('login' in result)) throw new Error('not signed in');
  return result;
}

it('signs a person in with a code that they confirm', async () => {
  const code = await aws.begin('eu-west-1', PORTAL);
  expect(code).toMatchObject({ userCode: 'ABCD-EFGH', expiresInSeconds: 600, pollSeconds: 1 });
  expect(code.verificationUri).toMatch(/user_code=ABCD-EFGH$/);
  expect(await aws.poll(code.login)).toEqual({ answer: { type: 'waiting' } });
  sso.hurried = true;
  expect(await aws.poll(code.login)).toEqual({ answer: { type: 'slow_down' } });
  sso.decision = 'denies';
  expect(await aws.poll(code.login)).toEqual({
    answer: { type: 'refused', problem: 'the request was denied in AWS' },
  });
  expect(await aws.poll(code.login)).toMatchObject({ answer: { problem: /in time/ } });
  await expect(aws.begin('eu-west-1', 'https://elsewhere.example')).rejects.toThrow(/access portal/);
});

it('lists every page of accounts, and gives keys for a permission set', async () => {
  const { login } = await signIn();
  expect(await aws.accounts(login)).toEqual([
    { id: '444455556666', name: 'Production' },
    { id: '111122223333', name: 'Staging' },
  ]);
  expect(await aws.roles(login, '111122223333')).toEqual([{ name: 'Deploy' }, { name: 'ReadOnly' }]);
  const { values, expiresAt } = await aws.keys(login, { accountId: '111122223333', roleName: 'Deploy' });
  expect(Object.keys(values)).toEqual(['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN']);
  expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(3_500_000);
  await expect(aws.keys(login, { accountId: '444455556666', roleName: 'Deploy' })).rejects.toThrow(
    /may not use this account/,
  );
});

it('renews a login, and tells an end from a failure', async () => {
  const { login } = await signIn();
  const renewed = await aws.renew(login);
  expect(renewed.login).toMatchObject({ clientId: login.clientId });
  expect(renewed.login.accessToken).not.toBe(login.accessToken);
  await expect(aws.renew(login)).rejects.toThrow(AwsSignedOutError);
  sso.down = true;
  const failure = await aws.renew(renewed.login).catch((error: unknown) => error);
  expect(failure).not.toBeInstanceOf(AwsSignedOutError);
  expect(failure).toMatchObject({ message: 'AWS cannot answer at the moment' });
  sso.down = false;
  await aws.signOut(renewed.login);
  await expect(aws.accounts(renewed.login)).rejects.toThrow(AwsSignedOutError);
});

it('asks AWS in the region of the portal', async () => {
  const asked: string[] = [];
  const real = createAwsSso({
    signal: AbortSignal.timeout(1_000),
    fetch: (url) => {
      asked.push(String(url));
      return Promise.resolve(Response.json({ clientId: 'c', clientSecret: 's' }));
    },
  });
  await real.begin('eu-west-1', PORTAL).catch(() => undefined);
  await real.begin('cn-north-1', PORTAL).catch(() => undefined);
  await real
    .accounts({ region: 'eu-west-1', clientId: '', clientSecret: '', accessToken: '' })
    .catch(() => []);
  expect(asked).toEqual([
    'https://oidc.eu-west-1.amazonaws.com/client/register',
    'https://oidc.eu-west-1.amazonaws.com/device_authorization',
    'https://oidc.cn-north-1.amazonaws.com.cn/client/register',
    'https://oidc.cn-north-1.amazonaws.com.cn/device_authorization',
    'https://portal.sso.eu-west-1.amazonaws.com/assignment/accounts?max_result=100',
  ]);
});
