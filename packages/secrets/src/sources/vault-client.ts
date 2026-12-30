import { OutboundError, type OutboundFetch } from '@yoke/config/outbound';
import { z } from 'zod';
import { SourceError } from './errors.ts';

export interface VaultServer {
  address: string;
  namespace?: string | undefined;
  caCertificate?: string | undefined;
}

/** What ends something that Vault gave out: a token ends itself and all that was made with it. */
export const VaultEnding = z.object({
  kind: z.literal('vault'),
  address: z.string(),
  namespace: z.string().optional(),
  caCertificate: z.string().optional(),
  token: z.string(),
  /** Ends this lease alone, and leaves the token. */
  leaseId: z.string().optional(),
});
export type VaultEnding = z.infer<typeof VaultEnding>;

export interface VaultCall {
  token?: string;
  body?: object;
  signal: AbortSignal;
}

/** One request to the HTTP API. Rejects with a `SourceError` when there is no answer. */
export async function callVault(
  fetch: OutboundFetch,
  { address, namespace, caCertificate }: VaultServer,
  path: string,
  { token, body, signal }: VaultCall,
): Promise<Response> {
  try {
    return await fetch(`${address.replace(/\/+$/, '')}/v1/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        'x-vault-request': 'true',
        ...(namespace !== undefined && { 'x-vault-namespace': namespace }),
        ...(token !== undefined && { 'x-vault-token': token }),
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal,
      ca: caCertificate,
    });
  } catch (error) {
    if (error instanceof OutboundError) throw new SourceError(`Vault did not answer: ${error.message}`);
    throw error;
  }
}

/**
 * Ends what a source gave out. False when Vault refuses, which repeating does not change: it has ended
 * already, or the login may not do it.
 */
export async function endVaultCredential(
  ending: VaultEnding,
  { fetch, signal }: { fetch: OutboundFetch; signal: AbortSignal },
): Promise<boolean> {
  const { token, leaseId } = ending;
  const [path, body] =
    leaseId === undefined ? ['auth/token/revoke-self', {}] : ['sys/leases/revoke', { lease_id: leaseId }];
  const { status } = await callVault(fetch, ending, path, { token, body, signal });
  if (status >= 500 || status === 429) throw new SourceError(`Vault answered with status ${String(status)}`);
  return status < 300;
}
