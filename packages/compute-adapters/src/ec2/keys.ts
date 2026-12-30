import { createPrivateKey, createPublicKey, hkdfSync, type KeyObject } from 'node:crypto';

/** The secrets that machine keys are derived from. Same shape as the keyring of the secret store. */
export interface MachineAccessKeys {
  /** Used for new machines. The others open machines that were made with them. */
  currentKeyId: string;
  keys: ReadonlyMap<string, KeyObject>;
}

/** An Ed25519 key in the forms that OpenSSH reads. */
export interface SshKey {
  privateKey: string;
  publicKey: string;
}

/**
 * The key of one machine for one purpose. It is derived instead of stored, so that every worker can
 * reach a machine again after a stop, and so that repeating a request sends the same request.
 */
export function machineKeyPair(secret: KeyObject, purpose: 'login' | 'host', machine: string): SshKey {
  const seed = Buffer.from(hkdfSync('sha256', secret, 'yoke/ec2/ssh/v1', `${purpose}\0${machine}`, 32));
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
  const { x } = createPublicKey(createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })).export({
    format: 'jwk',
  });
  const publicBytes = Buffer.from(x ?? '', 'base64url');
  const type = 'ssh-ed25519';
  const publicBlob = Buffer.concat([field(type), field(publicBytes)]);

  // The format is described in PROTOCOL.key of OpenSSH. Without a passphrase, the check number that
  // tells a wrong one is of no use.
  const check = Buffer.alloc(8);
  const secretPart = Buffer.concat([
    check,
    publicBlob,
    field(Buffer.concat([seed, publicBytes])),
    field('yoke'),
  ]);
  const padding = Buffer.from([1, 2, 3, 4, 5, 6, 7].slice(0, (8 - (secretPart.length % 8)) % 8));
  const count = Buffer.from([0, 0, 0, 1]);
  const file = Buffer.concat([
    Buffer.from('openssh-key-v1\0'),
    field('none'),
    field('none'),
    field(''),
    count,
    field(publicBlob),
    field(Buffer.concat([secretPart, padding])),
  ]);
  const lines = file.toString('base64').match(/.{1,70}/g) ?? [];
  return {
    privateKey: [
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      ...lines,
      '-----END OPENSSH PRIVATE KEY-----',
      '',
    ].join('\n'),
    publicKey: `${type} ${publicBlob.toString('base64')} yoke`,
  };
}

function field(value: string | Buffer): Buffer {
  const content = Buffer.from(value);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(content.length);
  return Buffer.concat([length, content]);
}
