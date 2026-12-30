import { OutboundError } from '@yoke/config/outbound';
import type { SecretSourceConfig } from '@yoke/contracts';
import { z } from 'zod';
import { SourceError } from './errors.ts';
import type { SecretSource, SourceDeps } from './source.ts';

type VaultConfig = Extract<SecretSourceConfig, { kind: 'vault' }>;
type VaultCredential = { token: string } | { roleId: string; secretId: string };

const Login = z.object({
  auth: z.object({ client_token: z.string().min(1), lease_duration: z.number().nonnegative() }),
});
const Data = z.record(z.string(), z.unknown());
const Kv2 = z.object({ data: z.object({ data: Data }) });
const Dynamic = z.object({ data: Data, lease_duration: z.number().nonnegative() });
const Capabilities = z.object({ data: z.object({ capabilities: z.array(z.string()) }) });

interface VaultToken {
  token: string;
  /** Null when Vault did not say, as for a token that was entered. */
  expiresAt: Date | null;
}

/** HashiCorp Vault over its HTTP API: version 2 of the key/value engine, or any path with leases. */
export function createVaultSource(
  config: VaultConfig,
  credential: VaultCredential,
  { fetch, now, signal }: SourceDeps,
): SecretSource {
  const base = config.address.replace(/\/+$/, '');
  const encoded = (path: string) => path.split('/').map(encodeURIComponent).join('/');
  const path = encoded(config.engine === 'kv2' ? `${config.mount}/data/${config.path}` : config.path);

  async function ask<T>(
    what: 'the login' | 'the secret' | 'the check',
    to: string,
    schema: z.ZodType<T>,
    { token, body }: { token?: string; body?: object },
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${base}/v1/${to}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          'x-vault-request': 'true',
          ...(config.namespace !== undefined && { 'x-vault-namespace': config.namespace }),
          ...(token !== undefined && { 'x-vault-token': token }),
          ...(body && { 'content-type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
        signal,
      });
    } catch (error) {
      if (error instanceof OutboundError) throw new SourceError(`Vault did not answer: ${error.message}`);
      throw error;
    }
    const { status } = response;
    if (status === 404) throw new SourceError(`Vault has nothing at the path of ${what}`);
    if (status === 400 || status === 401 || status === 403) throw new SourceError(`Vault refused ${what}`);
    if (status !== 200) throw new SourceError(`Vault answered ${what} with status ${String(status)}`);
    const answer = schema.safeParse(await response.json().catch(() => undefined));
    if (!answer.success) throw new SourceError(`Vault answered ${what} with something else than expected`);
    return answer.data;
  }

  const inSeconds = (seconds: number): Date | null =>
    seconds > 0 ? new Date(now().getTime() + seconds * 1000) : null;

  async function login(): Promise<VaultToken> {
    if ('token' in credential) return { token: credential.token, expiresAt: null };
    const body = { role_id: credential.roleId, secret_id: credential.secretId };
    const { auth } = await ask('the login', `auth/${encoded(config.authMount)}/login`, Login, { body });
    return { token: auth.client_token, expiresAt: inSeconds(auth.lease_duration) };
  }

  return {
    async resolve() {
      const { token, expiresAt } = await login();
      if (config.engine === 'kv2') {
        const { data } = await ask('the secret', path, Kv2, { token });
        return { values: texts(data.data), expiresAt: null };
      }
      const answer = await ask('the secret', path, Dynamic, { token });
      // Vault ends a lease with the token that it was made with.
      const ends = [inSeconds(answer.lease_duration), expiresAt].filter((end) => end !== null);
      const first = ends.length === 0 ? null : new Date(Math.min(...ends.map((end) => end.getTime())));
      return { values: texts(answer.data), expiresAt: first };
    },

    // Reading a path with leases would make credentials, so this asks for the right to do it only.
    async check() {
      const { token } = await login();
      const body = { paths: [decodeURIComponent(path)] };
      const { data } = await ask('the check', 'sys/capabilities-self', Capabilities, { token, body });
      if (!data.capabilities.some((name) => name === 'read' || name === 'root')) {
        throw new SourceError('Vault does not allow this login to read the path');
      }
      if (config.engine === 'kv2') await ask('the secret', path, Kv2, { token });
    },
  };
}

/** Numbers and booleans as text. Anything with parts of its own is no value for a variable. */
const texts = (data: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(data).flatMap(([field, value]) =>
      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? [[field, String(value)]]
        : [],
    ),
  );
