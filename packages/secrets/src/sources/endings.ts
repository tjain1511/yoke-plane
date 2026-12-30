import type { OutboundFetch } from '@yoke/config/outbound';
import { z } from 'zod';
import type { SourceEnding } from './source.ts';
import { endVaultCredential, VaultEnding } from './vault-client.ts';

/** How the endings of a reading are kept in the secret store. */
export const StoredEndings = z.array(VaultEnding).min(1);

/**
 * Ends credentials before their time. False when the other side refuses one, which repeating does not
 * change. Rejects with a `SourceError` when it did not answer.
 */
export async function endCredentials(
  endings: readonly SourceEnding[],
  deps: { fetch: OutboundFetch; signal: AbortSignal },
): Promise<boolean> {
  let all = true;
  for (const ending of endings) all = (await endVaultCredential(ending, deps)) && all;
  return all;
}
