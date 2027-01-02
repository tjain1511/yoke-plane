import { randomBytes } from 'node:crypto';

/** The administrator of the real Vault that integration tests run against. See compose.yaml. */
export interface TestVault {
  address: string;
  call: (method: string, path: string, body?: object) => Promise<Record<string, unknown>>;
  /** Writes the newest version of a secret in the `secret` engine. */
  put: (path: string, data: Record<string, unknown>) => Promise<void>;
  /** A policy that can read these paths of the API. Returns its name. */
  policy: (paths: string[]) => Promise<string>;
  /** A token with this policy. */
  token: (policy: string) => Promise<string>;
  /** Ends a token now. For Vault it is the same as one that expired, without waiting for that. */
  revoke: (token: string) => Promise<void>;
  /** An AppRole with this policy. Its logins last for `ttl`, which is for what Vault says, not to wait for. */
  appRole: (policy: string, ttl?: string) => Promise<{ roleId: string; secretId: string }>;
}

const unique = () => `test-${randomBytes(6).toString('hex')}`;

/** Undefined when `TEST_VAULT_ADDR` is not set. */
export function testVault(): TestVault | undefined {
  const address = process.env['TEST_VAULT_ADDR'];
  if (address === undefined) return undefined;
  const root = process.env['TEST_VAULT_TOKEN'] ?? '';
  const call: TestVault['call'] = async (method, path, body) => {
    const response = await fetch(`${address}/v1/${path}`, {
      method,
      headers: { 'x-vault-token': root },
      ...(body && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`Vault answered ${method} ${path} with ${text}`);
    return text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
  };
  const field = (answer: Record<string, unknown>, part: string, name: string): string =>
    String((answer[part] as Record<string, unknown>)[name]);
  return {
    address,
    call,
    put: async (path, data) => {
      await call('POST', `secret/data/${path}`, { data });
    },
    policy: async (paths) => {
      const name = unique();
      const policy = paths.map((path) => `path "${path}" { capabilities = ["read"] }`).join('\n');
      await call('PUT', `sys/policies/acl/${name}`, { policy });
      return name;
    },
    token: async (policy) =>
      field(
        await call('POST', 'auth/token/create', { policies: [policy], ttl: '1h' }),
        'auth',
        'client_token',
      ),
    revoke: async (token) => {
      await call('POST', 'auth/token/revoke', { token });
    },
    appRole: async (policy, ttl = '1h') => {
      // Two test files may get here at once; whoever is second finds it enabled.
      if (!('approle/' in (await call('GET', 'sys/auth')))) {
        await call('POST', 'sys/auth/approle', { type: 'approle' }).catch(() => undefined);
      }
      const role = `auth/approle/role/${unique()}`;
      await call('POST', role, { token_policies: [policy], token_ttl: ttl, token_max_ttl: ttl });
      return {
        roleId: field(await call('GET', `${role}/role-id`), 'data', 'role_id'),
        secretId: field(await call('POST', `${role}/secret-id`), 'data', 'secret_id'),
      };
    },
  };
}
