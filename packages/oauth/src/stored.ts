import type { ConnectorOAuth, TenantScope, Trx } from '@yoke/db';
import type { SecretStore, SecretUse } from '@yoke/secrets';
import { AuthorizationServer } from './discovery.ts';
import type { OAuthClient } from './protocol.ts';

export interface OpenedClient {
  server: AuthorizationServer;
  resource: string;
  client: OAuthClient;
}

/**
 * What is needed to talk to a connector's authorization server, the client secret included. Undefined
 * when nobody has signed in yet. Throws `SecretUnavailableError`.
 */
export async function openClient(
  secrets: Pick<SecretStore, 'resolve'>,
  trx: Trx,
  tenant: TenantScope,
  { server, resource, client }: ConnectorOAuth,
  use: SecretUse,
): Promise<OpenedClient | undefined> {
  if (server === null || resource === null || client === null) return undefined;
  const { clientId, secretId, authMethod } = client;
  const clientSecret = secretId === null ? null : await secrets.resolve(trx, tenant, secretId, use);
  return {
    server: AuthorizationServer.parse(server),
    resource,
    client: { clientId, clientSecret, authMethod },
  };
}
