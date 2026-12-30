import type { CredentialView } from '@yoke/contracts';
import type { CredentialInfo } from '@yoke/db';

/** What the API tells about a stored credential. Never add the value. */
export const credentialView = (secret: CredentialInfo): CredentialView => ({
  fingerprint: secret.fingerprint,
  version: secret.version,
  createdAt: secret.createdAt.toISOString(),
  rotatedAt: secret.rotatedAt?.toISOString() ?? null,
  lastUsedAt: secret.lastUsedAt?.toISOString() ?? null,
});
