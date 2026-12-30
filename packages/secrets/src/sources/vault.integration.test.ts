import { createPublicKey } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOutboundFetch } from '@yoke/config/outbound';
import { SecretSourceConfig, type SecretSourceCredential } from '@yoke/contracts';
import { createMigratedDatabase } from '@yoke/db/testing';
import { testVault } from '@yoke/testing/vault';
import { expect, it } from 'vitest';
import { createIdentityIssuer, type IdentityIssuer } from '../identity.ts';
import { testKeyring } from '../testing.ts';
import { endCredentials, openSource, SourceError } from './index.ts';

const vault = testVault();
if (!vault) console.warn('SKIPPED: secrets from a real Vault, because TEST_VAULT_ADDR is unset');

const USE = {
  organizationId: 'organization',
  sourceId: 'source',
  projectId: 'project',
  sessionId: 'session',
  userId: 'user',
};
/** Any field that is not a token. */
const NONE = new Set(['password']);
const nobody: IdentityIssuer = {
  issuer: 'https://yoke.example.test',
  issue: () => Promise.reject(new Error('no identity in this test')),
  publicKeys: () => Promise.resolve([]),
  rewrap: () => Promise.resolve(),
};
const name = `kv-${String(Date.now())}`;
const open = (config: object, credential?: SecretSourceCredential, identity = nobody) =>
  openSource(
    SecretSourceConfig.parse({
      kind: 'vault',
      address: vault?.address,
      auth: 'token',
      engine: 'kv2',
      ...config,
    }),
    credential,
    USE,
    {
      fetch: createOutboundFetch({ allowPrivate: true, timeoutMs: 5_000, maxResponseBytes: 100_000 }),
      now: () => new Date(),
      signal: AbortSignal.timeout(20_000),
      identity,
      maxSeconds: 3_600,
    },
  );
const DEPS = {
  fetch: createOutboundFetch({ allowPrivate: true, timeoutMs: 5_000, maxResponseBytes: 100_000 }),
  signal: AbortSignal.timeout(300_000),
};
const problemOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => 'none',
    (error: unknown) => (error instanceof SourceError ? error.message : error),
  );

it.runIf(vault)('reads the newest version of a secret', async () => {
  if (!vault) return;
  await vault.put(name, { password: 'first', port: 5432, tls: true, nested: { a: 1 } });
  const token = await vault.token(await vault.policy([`secret/data/${name}`]));
  const source = open({ path: name }, { token });
  const { values, expiresAt, endings } = await source.resolve(NONE);
  expect(values).toMatchObject({ password: 'first', port: '5432', tls: 'true' });
  expect([expiresAt, endings]).toEqual([null, undefined]);
  await vault.put(name, { password: 'second' });
  expect((await source.resolve(NONE)).values).toMatchObject({ password: 'second' });
  expect(await problemOf(source.check())).toBe('none');

  await vault.call('DELETE', `secret/data/${name}`);
  expect(await problemOf(source.resolve(NONE))).toBe('Vault has nothing at the path of the secret');
});

it.runIf(vault)('logs in with an AppRole for every read, so a short login does not matter', async () => {
  if (!vault) return;
  await vault.put(`${name}-role`, { password: 'value' });
  const policy = await vault.policy([`secret/data/${name}-role`]);
  const config = { path: `${name}-role`, auth: 'approle' };
  const appRole = await vault.appRole(policy, '1s');
  const source = open(config, appRole);
  const token = await vault.token(policy, '1s');
  const withToken = open({ path: `${name}-role` }, { token });
  expect([(await source.resolve(NONE)).values, (await withToken.resolve(NONE)).values]).toMatchObject([
    { password: 'value' },
    { password: 'value' },
  ]);

  await sleep(2_500);
  expect((await source.resolve(NONE)).values).toMatchObject({ password: 'value' });
  // A token is used as it is. Once it has expired, somebody has to enter another one.
  expect(await problemOf(withToken.resolve(NONE))).toBe('Vault refused the secret');

  const wrong = open(config, { ...appRole, secretId: 'synthetic-wrong' });
  expect(await problemOf(wrong.resolve(NONE))).toBe('Vault refused the login');
});

it.runIf(vault)('says so in a check when the login may not read the path', async () => {
  if (!vault) return;
  const token = await vault.token(await vault.policy(['secret/data/something-else']));
  expect(await problemOf(open({ path: name }, { token }).check())).toBe(
    'Vault does not allow this login to read the path',
  );
});

it.runIf(vault)('makes database users with a lease, and none for a check', async () => {
  if (!vault) return;
  const { hostname, port, pathname, username, password } = new URL(process.env['TEST_DATABASE_URL'] ?? '');
  const mount = `database-${name}`;
  await vault.call('POST', `sys/mounts/${mount}`, { type: 'database' });
  try {
    await vault.call('POST', `${mount}/config/postgres`, {
      plugin_name: 'postgresql-database-plugin',
      allowed_roles: ['app'],
      connection_url: `postgresql://{{username}}:{{password}}@${hostname}:${port || '5432'}${pathname}?sslmode=disable`,
      username,
      password,
    });
    await vault.call('POST', `${mount}/roles/app`, {
      db_name: 'postgres',
      creation_statements: [
        `CREATE ROLE "{{name}}" WITH LOGIN PASSWORD '{{password}}' VALID UNTIL '{{expiration}}'`,
      ],
      default_ttl: '60s',
      max_ttl: '120s',
    });
    const path = `${mount}/creds/app`;
    const policy = `${name}-database`;
    // Vault gives nobody the right to end leases by default.
    await vault.call('PUT', `sys/policies/acl/${policy}`, {
      policy: `path "${path}" { capabilities = ["read"] }
        path "sys/leases/revoke" { capabilities = ["update"] }`,
    });
    const leases = async () =>
      vault
        .call('LIST', `sys/leases/lookup/${path}`)
        .then(({ data }) => (data as { keys: string[] }).keys.length)
        .catch(() => 0);

    const source = open({ engine: 'dynamic', path }, { token: await vault.token(policy) });
    await source.check();
    expect(await leases()).toBe(0);

    const [first, second] = [await source.resolve(NONE), await source.resolve(NONE)];
    expect(
      Object.keys(first.values)
        .filter((field) => !field.startsWith('@'))
        .sort(),
    ).toEqual(['password', 'username']);
    expect(first.values['username']).not.toBe(second.values['username']);
    expect(await leases()).toBe(2);
    // Ends that user alone, and not the token that was entered.
    expect(await endCredentials(first.endings ?? [], DEPS)).toBe(true);
    expect(await leases()).toBe(1);
    expect(await problemOf(source.check())).toBe('none');
    const seconds = (end: Date | null) => ((end?.getTime() ?? 0) - Date.now()) / 1000;
    expect(seconds(first.expiresAt)).toBeGreaterThan(50);
    expect(seconds(first.expiresAt)).toBeLessThanOrEqual(60);

    // The login ends before the lease does, and takes the lease with it.
    const short = open({ engine: 'dynamic', path, auth: 'approle' }, await vault.appRole(policy, '20s'));
    expect(seconds((await short.resolve(NONE)).expiresAt)).toBeLessThanOrEqual(20);
  } finally {
    // Removes the database users too.
    await vault.call('PUT', `sys/leases/revoke-prefix/${mount}`, { sync: true });
    await vault.call('DELETE', `sys/mounts/${mount}`);
  }
});

it.runIf(vault)('gives sessions a token of their own that can be ended', async () => {
  if (!vault) return;
  await vault.put(`${name}-token`, { password: 'value' });
  const policy = await vault.policy([`secret/data/${name}-token`]);
  // `default` lets it look itself up and end itself, but not make others.
  const login = await vault.appRole(policy, '10m');
  const wanted = new Set(['@token', '@address']);
  const reads = async (token: string) => {
    const response = await fetch(`${vault.address}/v1/secret/data/${name}-token`, {
      headers: { 'x-vault-token': token },
    });
    return response.status;
  };
  const config = { auth: 'approle', engine: 'none' };
  const given = await open(config, login).resolve(wanted);
  const token = given.values['@token'] ?? '';
  expect(given.values['@address']).toBe(vault.address);
  expect(await reads(token)).toBe(200);
  expect(await endCredentials(given.endings ?? [], DEPS)).toBe(true);
  expect(await reads(token)).toBe(403);
  // Ending it twice is no failure of anything, but Vault says no.
  expect(await endCredentials(given.endings ?? [], DEPS)).toBe(false);

  // A login that has no more than the policies that are named does not have to make another.
  const named = await open({ ...config, tokenPolicies: [policy] }, login).resolve(wanted);
  expect(await reads(named.values['@token'] ?? '')).toBe(200);
  expect(await endCredentials(named.endings ?? [], DEPS)).toBe(true);
  const narrower = open({ ...config, tokenPolicies: ['another'] }, login).resolve(wanted);
  expect(await problemOf(narrower)).toContain('have only the policies named here');

  // The one that was entered is never handed out.
  const root = process.env['TEST_VAULT_TOKEN'] ?? '';
  const stored = open({ engine: 'none', tokenPolicies: [policy], tokenSeconds: 120 }, { token: root });
  const child = await stored.resolve(wanted);
  expect(child.values['@token']).not.toBe(root);
  expect(await reads(child.values['@token'] ?? '')).toBe(200);
  const left = ((child.expiresAt?.getTime() ?? 0) - Date.now()) / 1000;
  expect(left).toBeGreaterThan(100);
  expect(left).toBeLessThanOrEqual(120);
  expect(await endCredentials(child.endings ?? [], DEPS)).toBe(true);
  expect(await reads(child.values['@token'] ?? '')).toBe(403);
  // Still works.
  await stored.check();
});

it.runIf(vault)('signs in with an identity token that Vault checks itself', async () => {
  if (!vault) return;
  const database = await createMigratedDatabase();
  const mount = `jwt-${name}`;
  try {
    const identity = createIdentityIssuer({
      db: database.app,
      keyring: testKeyring(),
      clock: { now: () => new Date() },
      issuer: 'https://yoke.example.test/api/v1/identity',
    });
    await vault.put(`${name}-jwt`, { password: 'value' });
    const policy = await vault.policy([`secret/data/${name}-jwt`]);
    await vault.call('POST', `sys/auth/${mount}`, { type: 'jwt' });
    const [key] = await identity.publicKeys();
    const pem = createPublicKey({ key: key ?? {}, format: 'jwk' }).export({ type: 'spki', format: 'pem' });
    await vault.call('POST', `auth/${mount}/config`, {
      jwt_validation_pubkeys: [pem],
      bound_issuer: identity.issuer,
    });
    const role = (subject: string) => ({
      role_type: 'jwt',
      user_claim: 'session_id',
      bound_audiences: ['vault'],
      bound_subject: subject,
      token_policies: [policy],
      token_ttl: '10m',
    });
    await vault.call('POST', `auth/${mount}/role/mine`, role('organization:organization:connection:source'));
    await vault.call('POST', `auth/${mount}/role/other`, role('organization:other:connection:source'));

    const config = { auth: 'jwt', authMount: mount, role: 'mine', path: `${name}-jwt` };
    const source = open(config, undefined, identity);
    expect((await source.resolve(NONE)).values).toMatchObject({ password: 'value' });
    await source.check();
    const elsewhere = open({ ...config, role: 'other' }, undefined, identity);
    expect(await problemOf(elsewhere.check())).toBe('Vault refused the login');
  } finally {
    await vault.call('DELETE', `sys/auth/${mount}`).catch(() => undefined);
    await database.drop();
  }
});
