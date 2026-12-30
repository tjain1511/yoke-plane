import { createHash, createHmac } from 'node:crypto';
import type { SshServer } from '@yoke/contracts';
import { sshKeyFrom } from '@yoke/compute-adapters';
import type { ApiConfig } from '../../config.ts';

export interface SshAddress {
  /** What people and their programs are told. */
  server: SshServer;
  /** The private half, for the server only. */
  hostKey: string;
}

/** As `ssh` shows it. */
export const fingerprintOf = (publicKey: Buffer): string =>
  `SHA256:${createHash('sha256').update(publicKey).digest('base64').replace(/=+$/, '')}`;

/**
 * Undefined in an installation without SSH. The host key follows from the secret of the installation, so
 * every api instance has the same one, and it stays the same when the containers are made anew.
 */
export function sshAddress({ YOKE_SSH_URL, YOKE_SESSION_SECRET }: ApiConfig): SshAddress | undefined {
  if (YOKE_SSH_URL === undefined) return undefined;
  const { hostname, port } = new URL(YOKE_SSH_URL);
  const seed = createHmac('sha256', YOKE_SESSION_SECRET).update('yoke/ssh-host-key').digest();
  const { privateKey, publicKey } = sshKeyFrom(seed);
  const [type = '', body = ''] = publicKey.split(' ');
  return {
    hostKey: privateKey,
    server: {
      host: hostname,
      port: port === '' ? 22 : Number(port),
      hostKey: { type, fingerprint: fingerprintOf(Buffer.from(body, 'base64')) },
    },
  };
}
