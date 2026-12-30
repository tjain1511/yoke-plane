import type { OutboundFetch } from '@yoke/config/outbound';
import type { SecretSourceConfig, SecretSourceCredential } from '@yoke/contracts';
import { credentialFits } from '@yoke/contracts';
import { createAwsRoleSource } from './aws-role.ts';
import { SourceError } from './errors.ts';
import { createStaticSource } from './static.ts';
import { createVaultSource } from './vault.ts';

export interface SourceValues {
  /** By field, as the source names them. */
  values: Record<string, string>;
  /** When the first of them stops working. Null when the source does not say. */
  expiresAt: Date | null;
}

/** One place where secrets come from. Everything that is special about a kind is behind this. */
export interface SecretSource {
  /** Reads the values as they are now. Throws a `SourceError` when there are none. */
  resolve(): Promise<SourceValues>;
  /** Finds out whether `resolve` would work, without making credentials that somebody has to end. */
  check(): Promise<void>;
}

export interface SourceDeps {
  /** Has to limit addresses, size and time: tenants enter the addresses. */
  fetch: OutboundFetch;
  now: () => Date;
  /** Ends whatever is still going on. */
  signal: AbortSignal;
  /** Instead of the address of AWS STS. Only the operator can set it. */
  stsEndpoint?: string | undefined;
}

/** Who the values are for. Shows up in the logs of the source, where it has any. */
export interface SourceUse {
  sessionId: string;
  userId: string;
}

export function openSource(
  config: SecretSourceConfig,
  credential: SecretSourceCredential,
  use: SourceUse,
  deps: SourceDeps,
): SecretSource {
  if (credentialFits(config, credential)) {
    if (config.kind === 'static' && 'value' in credential) return createStaticSource(credential);
    if (config.kind === 'vault' && ('token' in credential || 'roleId' in credential)) {
      return createVaultSource(config, credential, deps);
    }
    if (config.kind === 'aws_role' && 'accessKeyId' in credential) {
      return createAwsRoleSource(config, credential, use, deps);
    }
  }
  throw new SourceError('its credential does not belong to its configuration');
}
