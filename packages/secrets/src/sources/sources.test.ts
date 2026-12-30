import { createOutboundFetch } from '@yoke/config/outbound';
import {
  CreateSecretBinding,
  CreateSecretSource,
  SecretSourceConfig,
  type SecretSourceCredential,
} from '@yoke/contracts';
import { type FakeSts, startFakeSts } from '@yoke/testing/sts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AWS_FIELDS, openSource, type SecretSource, SourceError } from './index.ts';

const KEYS = { accessKeyId: 'AKIASYNTHETIC', secretAccessKey: 'synthetic-base-secret' };
const ROLE = { kind: 'aws_role', region: 'eu-west-1', roleArn: 'arn:aws:iam::111122223333:role/agents' };
const USE = { sessionId: '0193f3a0-0000-7000-8000-000000000001', userId: 'user-1' };

let sts: FakeSts;
beforeEach(async () => {
  sts = await startFakeSts();
});
afterEach(() => sts.close());

const open = (config: object, credential: SecretSourceCredential, allowPrivate = true): SecretSource =>
  openSource(SecretSourceConfig.parse(config), credential, USE, {
    fetch: createOutboundFetch({ allowPrivate, timeoutMs: 2_000, maxResponseBytes: 100_000 }),
    now: () => new Date(),
    signal: AbortSignal.timeout(5_000),
    stsEndpoint: sts.url,
  });
const problemOf = async (work: Promise<unknown>): Promise<string> => {
  const error = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof SourceError)) throw new Error('expected a SourceError', { cause: error });
  return error.message;
};

describe('an AWS role', () => {
  it('gives new keys for every read, under the name of the session', async () => {
    const source = open({ ...ROLE, externalId: 'tenant-7', durationSeconds: 900 }, KEYS);
    const [first, second] = [await source.resolve(), await source.resolve()];
    expect(sts.requests[0]).toMatchObject({
      Action: 'AssumeRole',
      RoleArn: ROLE.roleArn,
      RoleSessionName: `yoke-${USE.sessionId}`,
      ExternalId: 'tenant-7',
      DurationSeconds: '900',
      signedBy: KEYS.accessKeyId,
    });
    expect(first.values).toEqual({
      AWS_ACCESS_KEY_ID: sts.issued[0]?.accessKeyId,
      AWS_SECRET_ACCESS_KEY: sts.issued[0]?.secretAccessKey,
      AWS_SESSION_TOKEN: sts.issued[0]?.sessionToken,
    });
    expect(Object.keys(first.values)).toEqual([...AWS_FIELDS]);
    expect(second.values).not.toEqual(first.values);
    const seconds = ((first.expiresAt?.getTime() ?? 0) - Date.now()) / 1000;
    expect(seconds).toBeGreaterThan(880);
    expect(seconds).toBeLessThanOrEqual(900);
  });

  it('explains a refusal in its own words', async () => {
    const source = open(ROLE, KEYS);
    sts.refuseWith = 'AccessDenied';
    expect(await problemOf(source.resolve())).toMatch(/^AWS does not allow these keys to assume the role/);
    sts.refuseWith = 'SomethingNew';
    const other = await problemOf(source.check());
    expect(other).toBe('AWS refused to give keys for the role');
    expect(other).not.toContain(KEYS.accessKeyId);
  });

  it('checks with the shortest keys there are', async () => {
    await open({ ...ROLE, durationSeconds: 7_200 }, KEYS).check();
    expect(sts.requests.map((request) => request['DurationSeconds'])).toEqual(['900']);
  });
});

describe('any source', () => {
  it('has a credential of its own kind', () => {
    expect(() => open({ kind: 'static' }, KEYS)).toThrow(SourceError);
    expect(() => open(ROLE, { value: 'x' })).toThrow(SourceError);
    const vault = { kind: 'vault', address: 'https://vault.test', auth: 'approle', engine: 'kv2', path: 'a' };
    expect(() => open(vault, { token: 'x' })).toThrow(SourceError);
  });

  it('cannot reach a private address unless the operator allows it', async () => {
    const vault = { kind: 'vault', address: sts.url, auth: 'token', engine: 'kv2', path: 'a' };
    const problem = await problemOf(open(vault, { token: 'synthetic' }, false).resolve());
    expect(problem).toBe('Vault did not answer: this installation does not allow its address');
    expect(sts.requests).toEqual([]);
  });
});

describe('the contracts', () => {
  const vault = { kind: 'vault', address: 'https://vault.test', auth: 'token', engine: 'kv2' };
  const accepts = (config: object) => SecretSourceConfig.safeParse(config).success;

  it('refuse paths that lead elsewhere', () => {
    expect(['team/app', 'a', 'team/app one/x.y'].map((path) => accepts({ ...vault, path }))).toEqual([
      true,
      true,
      true,
    ]);
    for (const path of ['', '/a', 'a/', 'a//b', '..', 'a/../b', './a', 'a/..', 'a?b=c', 'a%2fb', 'a#b']) {
      expect(accepts({ ...vault, path }), path).toBe(false);
    }
  });

  it('refuse a session name that AWS would', () => {
    const accept = (sessionName: string) => accepts({ ...ROLE, sessionName });
    expect([accept('yoke-{sessionId}'), accept('a b'), accept('{sessionId}{userId}')]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('refuse a credential of another kind', () => {
    const input = { name: 'x', config: { kind: 'static' } };
    expect(CreateSecretSource.safeParse({ ...input, credential: { value: 'x' } }).success).toBe(true);
    expect(CreateSecretSource.safeParse({ ...input, credential: { token: 'x' } }).success).toBe(false);
  });

  it('refuse variables that the platform or a harness uses', () => {
    const accept = (name: string) =>
      CreateSecretBinding.safeParse({
        sourceId: USE.sessionId,
        mode: 'always',
        delivery: { type: 'environment', variables: { [name]: 'value' } },
      }).success;
    expect(['DATABASE_URL', 'AWS_ACCESS_KEY_ID', 'NODE_AUTH_TOKEN'].map(accept)).toEqual([true, true, true]);
    for (const name of [
      'PATH',
      'path',
      'LD_PRELOAD',
      'NODE_OPTIONS',
      'YOKE_CREDENTIALS_TOKEN',
      'ANTHROPIC_BASE_URL',
      'https_proxy',
      '1A',
      'A-B',
    ]) {
      expect(accept(name), name).toBe(false);
    }
  });
});
