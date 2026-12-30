import type { OutboundFetch } from '@yoke/config/outbound';
import type { SecretSourceConfig, SecretSourceCredential } from '@yoke/contracts';
import { credentialFits } from '@yoke/contracts';
import type { IdentityIssuer } from '../identity.ts';
import { createAwsRoleSource } from './aws-role.ts';
import { SourceError } from './errors.ts';
import { createStaticSource } from './static.ts';
import type { VaultEnding } from './vault-client.ts';
import { createVaultSource } from './vault.ts';

export interface SourceValues {
  /** By field, as the source names them. */
  values: Record<string, string>;
  /** When the first of them stops working. Null when the source does not say. */
  expiresAt: Date | null;
  /** What ends these values before that. A secret. Empty when nothing can, or nothing has to. */
  endings?: SourceEnding[];
}
/** Holds everything that is needed, so that it works after the source was changed or removed. */
export type SourceEnding = VaultEnding;

/** One place where secrets come from. Everything that is special about a kind is behind this. */
export interface SecretSource {
  /**
   * Reads the values as they are now. `fields` are those that somebody needs; what else there is may be
   * left out. Throws a `SourceError` when there are none.
   */
  resolve(fields: ReadonlySet<string>): Promise<SourceValues>;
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
  /** Signs who the session is, for sources without a stored credential. */
  identity: IdentityIssuer;
  /** Nothing that is made for a session may work for longer. */
  maxSeconds: number;
}

/** Who the values are for. Shows up in the logs of the source, where it has any. */
export interface SourceUse {
  organizationId: string;
  sourceId: string;
  projectId: string;
  sessionId: string;
  userId: string;
}

export function openSource(
  config: SecretSourceConfig,
  credential: SecretSourceCredential | undefined,
  use: SourceUse,
  deps: SourceDeps,
): SecretSource {
  if (credentialFits(config, credential)) {
    if (config.kind === 'static' && credential && 'value' in credential) {
      return createStaticSource(credential);
    }
    if (config.kind === 'vault') {
      if (!credential) return createVaultSource(config, undefined, use, deps);
      if ('token' in credential || 'roleId' in credential) {
        return createVaultSource(config, credential, use, deps);
      }
    }
    if (config.kind === 'aws_role') {
      if (!credential) return createAwsRoleSource(config, undefined, use, deps);
      if ('accessKeyId' in credential) return createAwsRoleSource(config, credential, use, deps);
    }
  }
  // The api opens those itself, with the login that it keeps.
  if (config.kind === 'aws_sso') throw new SourceError('nobody has signed in to AWS for it yet');
  if (config.kind === 'vpn_wireguard') throw new SourceError('it is a private network and has no values');
  throw new SourceError('its credential does not belong to its configuration');
}
