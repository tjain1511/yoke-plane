import { setTimeout as sleep } from 'node:timers/promises';
import { createOutboundFetch } from '@yoke/config/outbound';
import { SecretSourceConfig, type SecretSourceCredential } from '@yoke/contracts';
import { testVault } from '@yoke/testing/vault';
import { expect, it } from 'vitest';
import { openSource, SourceError } from './index.ts';

const vault = testVault();
if (!vault) console.warn('SKIPPED: secrets from a real Vault, because TEST_VAULT_ADDR is unset');

const name = `kv-${String(Date.now())}`;
const open = (config: object, credential: SecretSourceCredential) =>
  openSource(
    SecretSourceConfig.parse({
      kind: 'vault',
      address: vault?.address,
      auth: 'token',
      engine: 'kv2',
      ...config,
    }),
    credential,
    { sessionId: 'session', userId: 'user' },
    {
      fetch: createOutboundFetch({ allowPrivate: true, timeoutMs: 5_000, maxResponseBytes: 100_000 }),
      now: () => new Date(),
      signal: AbortSignal.timeout(20_000),
    },
  );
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
  expect(await source.resolve()).toEqual({
    values: { password: 'first', port: '5432', tls: 'true' },
    expiresAt: null,
  });
  await vault.put(name, { password: 'second' });
  expect((await source.resolve()).values).toEqual({ password: 'second' });
  expect(await problemOf(source.check())).toBe('none');

  await vault.call('DELETE', `secret/data/${name}`);
  expect(await problemOf(source.resolve())).toBe('Vault has nothing at the path of the secret');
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
  expect([(await source.resolve()).values, (await withToken.resolve()).values]).toEqual([
    { password: 'value' },
    { password: 'value' },
  ]);

  await sleep(2_500);
  expect((await source.resolve()).values).toEqual({ password: 'value' });
  // A token is used as it is. Once it has expired, somebody has to enter another one.
  expect(await problemOf(withToken.resolve())).toBe('Vault refused the secret');

  const wrong = open(config, { ...appRole, secretId: 'synthetic-wrong' });
  expect(await problemOf(wrong.resolve())).toBe('Vault refused the login');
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
    const policy = await vault.policy([path]);
    const leases = async () =>
      vault
        .call('LIST', `sys/leases/lookup/${path}`)
        .then(({ data }) => (data as { keys: string[] }).keys.length)
        .catch(() => 0);

    const source = open({ engine: 'dynamic', path }, { token: await vault.token(policy) });
    await source.check();
    expect(await leases()).toBe(0);

    const [first, second] = [await source.resolve(), await source.resolve()];
    expect(Object.keys(first.values).sort()).toEqual(['password', 'username']);
    expect(first.values['username']).not.toBe(second.values['username']);
    expect(await leases()).toBe(2);
    const seconds = (end: Date | null) => ((end?.getTime() ?? 0) - Date.now()) / 1000;
    expect(seconds(first.expiresAt)).toBeGreaterThan(50);
    expect(seconds(first.expiresAt)).toBeLessThanOrEqual(60);

    // The login ends before the lease does, and takes the lease with it.
    const short = open({ engine: 'dynamic', path, auth: 'approle' }, await vault.appRole(policy, '20s'));
    expect(seconds((await short.resolve()).expiresAt)).toBeLessThanOrEqual(20);
  } finally {
    // Removes the database users too.
    await vault.call('PUT', `sys/leases/revoke-prefix/${mount}`, { sync: true });
    await vault.call('DELETE', `sys/mounts/${mount}`);
  }
});
