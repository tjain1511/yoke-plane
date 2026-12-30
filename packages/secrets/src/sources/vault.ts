import { type SecretSourceConfig, VAULT_FIELDS } from '@yoke/contracts';
import { z } from 'zod';
import { identitySubject } from '../identity.ts';
import { SourceError } from './errors.ts';
import type { SecretSource, SourceDeps, SourceUse, SourceValues } from './source.ts';
import { callVault, endVaultCredential, type VaultEnding } from './vault-client.ts';

type VaultConfig = Extract<SecretSourceConfig, { kind: 'vault' }>;
type VaultCredential = { token: string } | { roleId: string; secretId: string };

const Login = z.object({
  auth: z.object({
    client_token: z.string().min(1),
    lease_duration: z.number().nonnegative(),
    policies: z.array(z.string()).nullish(),
  }),
});
const Data = z.record(z.string(), z.unknown());
const Kv2 = z.object({ data: z.object({ data: Data }) });
const Dynamic = z.object({
  data: Data,
  lease_id: z.string().optional(),
  lease_duration: z.number().nonnegative(),
});
const Capabilities = z.object({ data: z.object({ capabilities: z.array(z.string()) }) });
const Self = z.object({ data: z.object({}) });

interface VaultToken {
  token: string;
  /** Null when Vault did not say, as for a token that was entered. */
  expiresAt: Date | null;
  /** Made for this reading, so nobody else needs it. The one that was entered is not. */
  own: boolean;
  /** All that it has. Undefined when Vault did not say. */
  policies?: readonly string[] | undefined;
}

/**
 * HashiCorp Vault over its HTTP API: version 2 of the key/value engine, any path with leases, or a token
 * for programs that speak to Vault themselves.
 */
export function createVaultSource(
  config: VaultConfig,
  credential: VaultCredential | undefined,
  use: SourceUse,
  { fetch, now, signal, identity, maxSeconds }: SourceDeps,
): SecretSource {
  const encoded = (path: string) => path.split('/').map(encodeURIComponent).join('/');
  const plainPath =
    config.engine === 'kv2' ? `${config.mount}/data/${config.path ?? ''}` : (config.path ?? '');
  const path = encoded(plainPath);

  async function ask<T>(
    what: 'the login' | 'the secret' | 'the check' | 'a token for the session',
    to: string,
    schema: z.ZodType<T>,
    { token, body }: { token?: string; body?: object },
  ): Promise<T> {
    const response = await callVault(fetch, config, to, {
      signal,
      ...(token !== undefined && { token }),
      ...(body && { body }),
    });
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
    if (credential && 'token' in credential) return { token: credential.token, expiresAt: null, own: false };
    const { organizationId, projectId, sessionId, userId } = use;
    const body = credential
      ? { role_id: credential.roleId, secret_id: credential.secretId }
      : {
          role: config.role,
          jwt: await identity.issue({
            subject: identitySubject(use),
            audience: config.audience,
            claims: {
              organization_id: organizationId,
              project_id: projectId,
              session_id: sessionId,
              user_id: userId,
            },
          }),
        };
    const { auth } = await ask('the login', `auth/${encoded(config.authMount)}/login`, Login, { body });
    const expiresAt = inSeconds(auth.lease_duration);
    return { token: auth.client_token, expiresAt, own: true, policies: auth.policies ?? undefined };
  }

  const ending = (token: string, leaseId?: string): VaultEnding => ({
    kind: 'vault',
    address: config.address,
    ...(config.namespace !== undefined && { namespace: config.namespace }),
    ...(config.caCertificate !== undefined && { caCertificate: config.caCertificate }),
    token,
    ...(leaseId !== undefined && { leaseId }),
  });
  /** It ends by itself too, so a Vault that refuses changes nothing. */
  const drop = async ({ token, own }: VaultToken): Promise<void> => {
    if (own) await endVaultCredential(ending(token), { fetch, signal }).catch(() => false);
  };

  /** A token for the session. Never the one that was entered, which works for longer than a turn. */
  async function sessionToken(by: VaultToken): Promise<VaultToken> {
    const policies = config.tokenPolicies;
    const seconds = Math.min(config.tokenSeconds, maxSeconds);
    const left = by.expiresAt ? (by.expiresAt.getTime() - now().getTime()) / 1000 : Infinity;
    // Vault gives `default` to every token, also to a new one.
    const allowed = new Set([...policies, 'default']);
    const isNarrow = policies.length === 0 || (by.policies?.every((name) => allowed.has(name)) ?? false);
    if (by.own && isNarrow && left <= seconds) return by;
    const body = {
      ...(policies.length > 0 && { policies }),
      ttl: `${String(seconds)}s`,
      explicit_max_ttl: `${String(seconds)}s`,
      renewable: false,
      display_name: 'yoke-session',
      meta: { session_id: use.sessionId, user_id: use.userId },
    };
    const { auth } = await ask('a token for the session', 'auth/token/create', Login, {
      token: by.token,
      body,
    }).catch((error: unknown) => {
      if (!(error instanceof SourceError) || !by.own) throw error;
      throw new SourceError(
        `${error.message}: let the login create tokens, or let its own ` +
          `${isNarrow ? '' : 'have only the policies named here and '}end within ${String(seconds)} seconds`,
      );
    });
    return { token: auth.client_token, expiresAt: inSeconds(auth.lease_duration), own: true };
  }

  async function read(by: VaultToken): Promise<{ values: Record<string, string>; lease?: VaultLease }> {
    if (config.engine === 'none') throw new SourceError('it is set up to give tokens only');
    if (config.engine === 'kv2') {
      const { data } = await ask('the secret', path, Kv2, { token: by.token });
      return { values: texts(data.data) };
    }
    const answer = await ask('the secret', path, Dynamic, { token: by.token });
    const lease = { id: answer.lease_id ?? '', expiresAt: inSeconds(answer.lease_duration) };
    return { values: texts(answer.data), lease };
  }

  return {
    async resolve(fields): Promise<SourceValues> {
      const own = new Set<string>(Object.values(VAULT_FIELDS));
      const wantsToken = fields.has(VAULT_FIELDS.token);
      const by = await login();
      try {
        const found = [...fields].some((field) => !own.has(field)) ? await read(by) : { values: {} };
        const token = wantsToken ? await sessionToken(by) : undefined;
        const values: Record<string, string> = {
          ...found.values,
          [VAULT_FIELDS.address]: config.address.replace(/\/+$/, ''),
          // Programs take an empty one for none.
          [VAULT_FIELDS.namespace]: config.namespace ?? '',
          [VAULT_FIELDS.ca]: config.caCertificate ?? '',
          ...(token && { [VAULT_FIELDS.token]: token.token }),
        };
        const lease = 'lease' in found ? found.lease : undefined;
        if (!lease && !token) {
          await drop(by);
          return { values, expiresAt: null };
        }
        // Vault ends a lease, and a token, with the token that it was made with.
        const ends = [lease?.expiresAt, token?.expiresAt, by.expiresAt].filter((end) => end instanceof Date);
        const first = ends.length === 0 ? null : new Date(Math.min(...ends.map((end) => end.getTime())));
        return {
          values,
          expiresAt: first,
          endings: by.own
            ? [ending(by.token)]
            : [
                ...(token ? [ending(token.token)] : []),
                ...(lease && lease.id !== '' ? [ending(by.token, lease.id)] : []),
              ],
        };
      } catch (error) {
        await drop(by);
        throw error;
      }
    },

    // Reading a path with leases would make credentials, so this asks for the right to do it only.
    async check() {
      const by = await login();
      try {
        const { token } = by;
        if (config.engine === 'none') {
          await ask('the check', 'auth/token/lookup-self', Self, { token });
          return;
        }
        const { data } = await ask('the check', 'sys/capabilities-self', Capabilities, {
          token,
          body: { paths: [plainPath] },
        });
        if (!data.capabilities.some((name) => name === 'read' || name === 'root')) {
          throw new SourceError('Vault does not allow this login to read the path');
        }
        if (config.engine === 'kv2') await ask('the secret', path, Kv2, { token });
      } finally {
        await drop(by);
      }
    },
  };
}

interface VaultLease {
  id: string;
  expiresAt: Date | null;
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
