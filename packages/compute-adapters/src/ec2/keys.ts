import { hkdfSync, type KeyObject } from 'node:crypto';
import { type SshKey, sshKeyFrom } from '../ssh-key.ts';

export type { SshKey };

/** The secrets that machine keys are derived from. Same shape as the keyring of the secret store. */
export interface MachineAccessKeys {
  /** Used for new machines. The others open machines that were made with them. */
  currentKeyId: string;
  keys: ReadonlyMap<string, KeyObject>;
}

/**
 * The key of one machine for one purpose. It is derived instead of stored, so that every worker can
 * reach a machine again after a stop, and so that repeating a request sends the same request.
 */
export function machineKeyPair(secret: KeyObject, purpose: 'login' | 'host', machine: string): SshKey {
  const seed = Buffer.from(hkdfSync('sha256', secret, 'yoke/ec2/ssh/v1', `${purpose}\0${machine}`, 32));
  return sshKeyFrom(seed);
}
