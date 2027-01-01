import type { SecretBindingView, SecretSourceConfig } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { checkSource, NEW_SOURCE, NO_CREDENTIAL, type SourceValues, sourceValues } from './source-values.ts';
import { setupSteps } from './identity-steps.ts';
import { bindingProblem, connectionTrouble, mayLeaveOut, signInEnd, failedSource } from './secrets.ts';

const vault: SourceValues = {
  ...NEW_SOURCE,
  kind: 'vault',
  address: ' https://vault.example.test ',
  path: 'team/app',
};
const approle = { ...NO_CREDENTIAL, roleId: 'role', secretId: 'secret' };

describe('the settings of a source', () => {
  it('sends only what belongs to the kind', () => {
    // What was typed for another kind stays in its fields.
    const values = { ...vault, roleArn: 'left over' };
    expect(checkSource(values, { ...approle, value: 'left over' })).toEqual({
      ok: true,
      input: {
        config: {
          kind: 'vault',
          address: 'https://vault.example.test',
          auth: 'approle',
          authMount: 'approle',
          engine: 'kv2',
          mount: 'secret',
          path: 'team/app',
          audience: 'vault',
          tokenPolicies: [],
          tokenSeconds: 3600,
        },
        credential: { roleId: 'role', secretId: 'secret' },
      },
    });
  });

  it('keeps a fixed value exactly as it is, with its lines and spaces', () => {
    const value = ' -----BEGIN KEY-----\nabc\n';
    expect(checkSource(NEW_SOURCE, { ...NO_CREDENTIAL, value })).toEqual({
      ok: true,
      input: { config: { kind: 'static' }, credential: { value } },
    });
  });

  it('explains every field that is missing or wrong', () => {
    expect(checkSource({ ...vault, address: 'vault', path: '' }, NO_CREDENTIAL)).toEqual({
      ok: false,
      problems: {
        address: 'Must be an http(s) URL.',
        path: 'Enter the path of the secret.',
        roleId: 'Enter the role ID.',
        secretId: 'Enter the secret ID.',
      },
    });
    const role = { ...NEW_SOURCE, kind: 'aws_role' as const, roleArn: 'arn:aws:iam::1:user/a', minutes: '5' };
    expect(checkSource(role, { ...NO_CREDENTIAL, accessKeyId: 'a', secretAccessKey: 'b' })).toEqual({
      ok: false,
      problems: {
        region: 'Enter a region.',
        roleArn: 'Must be the ARN of a role.',
        minutes: 'Enter a whole number from 15 to 720.',
      },
    });
  });

  it.each<SecretSourceConfig>([
    { kind: 'static' },
    {
      kind: 'vault',
      address: 'https://vault.example.test',
      namespace: 'team',
      auth: 'token',
      authMount: 'approle',
      engine: 'dynamic',
      mount: 'secret',
      path: 'database/creds/app',
      audience: 'vault',
      tokenPolicies: ['read-app', 'read-db'],
      tokenSeconds: 600,
    },
    {
      kind: 'vault',
      address: 'https://vault.example.test',
      auth: 'jwt',
      authMount: 'jwt',
      role: 'yoke',
      audience: 'mine',
      engine: 'none',
      mount: 'secret',
      tokenPolicies: [],
      tokenSeconds: 3600,
    },
    {
      kind: 'aws_role',
      region: 'eu-west-1',
      roleArn: 'arn:aws:iam::123456789012:role/agents',
      sessionName: 'yoke-{sessionId}',
      durationSeconds: 1800,
      auth: 'web_identity',
      audience: 'sts.amazonaws.com',
      sessionTags: true,
      sessionPolicy: '{"Statement":[]}',
    },
    {
      kind: 'aws_role',
      region: 'eu-west-1',
      roleArn: 'arn:aws:iam::123456789012:role/agents',
      externalId: 'abc',
      sessionName: 'yoke-{sessionId}',
      durationSeconds: 1800,
      auth: 'access_key',
      audience: 'sts.amazonaws.com',
      sessionTags: false,
    },
  ])('of kind $kind come back as they were stored', (config) => {
    const filled = {
      value: 'a',
      token: 'b',
      roleId: 'c',
      secretId: 'd',
      accessKeyId: 'e',
      secretAccessKey: 'f',
      presharedKey: 'c2hhcmVkLWtleS1mb3ItYS10ZXN0LTAwMDAwMDAwMDA=',
    };
    expect(checkSource(sourceValues(config), filled)).toMatchObject({ ok: true, input: { config } });
  });
});

it('explains how the other side lets in this connection and no other', () => {
  const identity = {
    issuer: 'https://yoke.example.test/api/v1/identity',
    subject: 'organization:a:connection:b',
    audience: 'sts.amazonaws.com',
    reachable: true,
  };
  const config = checkSource(
    {
      ...NEW_SOURCE,
      kind: 'aws_role',
      awsAuth: 'web_identity',
      region: 'eu-west-1',
      roleArn: 'arn:aws:iam::123456789012:role/a',
    },
    NO_CREDENTIAL,
  );
  if (!config.ok) throw new Error(JSON.stringify(config.problems));
  const [, policy] = setupSteps({ config: config.input.config, identity });
  expect(JSON.parse(policy?.code ?? '')).toMatchObject({
    Statement: [
      {
        Principal: {
          Federated: 'arn:aws:iam::123456789012:oidc-provider/yoke.example.test/api/v1/identity',
        },
        Action: ['sts:AssumeRoleWithWebIdentity', 'sts:TagSession'],
        Condition: {
          StringEquals: {
            'yoke.example.test/api/v1/identity:aud': 'sts.amazonaws.com',
            'yoke.example.test/api/v1/identity:sub': 'organization:a:connection:b',
          },
        },
      },
    ],
  });
  const role = { ...vault, auth: 'jwt' as const, authMount: 'jwt', role: "it's" };
  const stored = checkSource(role, NO_CREDENTIAL);
  if (!stored.ok) throw new Error(JSON.stringify(stored.problems));
  expect(stored.input.credential).toBeUndefined();
  const steps = setupSteps({ config: stored.input.config, identity });
  expect(steps[1]?.code).toContain("vault write 'auth/jwt/role/it'\\''s'");
  expect(steps[1]?.code).toContain("bound_subject='organization:a:connection:b'");
  // As long as sessions may have it, or Vault would have to let the login make shorter ones.
  const short = setupSteps({
    config: { ...stored.input.config, tokenSeconds: 900 } as typeof config.input.config,
    identity,
  });
  expect(short[1]?.code).toContain('token_ttl=900s');
  expect(setupSteps({ config: { kind: 'static' }, identity: null })).toEqual([]);
});

it('recognises a turn that failed because of a source', () => {
  expect(failedSource('The connection "My "best" one" cannot be used: Vault said no.')).toEqual({
    name: 'My "best" one',
    why: 'Vault said no.',
  });
  expect(failedSource('The harness stopped.')).toBeNull();
});

describe('what is known about a connection', () => {
  const since = '2026-01-01T00:00:00.000Z';
  const source: SecretBindingView['source'] = {
    ...{ id: '1', name: 'A', kind: 'static', status: 'active', scope: 'organization' },
    ...{ required: false, problem: null, signIn: null },
  };
  const problem = { code: 'unavailable', reason: 'Vault did not answer', since } as const;
  const broken = { ...source, problem };

  it('says why turns do not get it', () => {
    expect(bindingProblem({ source: broken })).toBe('Vault did not answer');
    expect(connectionTrouble([{ source }])).toBeNull();
    // Given twice, it is still one.
    expect(connectionTrouble([{ source }, { source: broken }, { source: broken }])).toBe(
      'Connection “A” does not work: Vault did not answer',
    );
    expect(connectionTrouble([{ source: broken }, { source: { ...broken, id: '2' } }])).toBe(
      '2 connections do not work',
    );
  });

  it('lets a session leave it out unless sessions need it', () => {
    expect(mayLeaveOut({ source })).toBe(true);
    expect(mayLeaveOut({ source: { ...source, required: true } })).toBe(false);
    // Nobody is held to their own.
    expect(mayLeaveOut({ source: { ...source, required: true, scope: 'personal' } })).toBe(true);
  });

  it('says when a sign-in ends, where that is known', () => {
    const now = Date.parse(since);
    const at = (ms: number) => new Date(now + ms).toISOString();
    const end = (status: 'pending' | 'signed_in' | 'ended', endsAt: string | null) =>
      signInEnd({ status, endsAt }, now);
    expect(signInEnd(null, now)).toBeNull();
    expect(end('pending', null)).toBeNull();
    expect(end('signed_in', null)).toBeNull();
    expect(end('signed_in', at(2 * 3_600_000))).toEqual({ ended: false, text: 'sign-in expires in 2 hours' });
    expect(end('signed_in', at(30_000))?.text).toBe('sign-in expires within a minute');
    expect(end('signed_in', at(0))).toEqual({ ended: true, text: 'sign-in expired' });
    expect(end('ended', null)?.ended).toBe(true);
  });
});
