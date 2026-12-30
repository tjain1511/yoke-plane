import ssh2 from 'ssh2';
import { ApiError } from '../../http/errors.ts';
import { fingerprintOf } from './address.ts';

const MIN_RSA_BITS = 2048;

/** A public key as people paste it. Throws an error that says what is wrong with it. */
export function readPublicKey(text: string): {
  type: string;
  publicKey: string;
  fingerprint: string;
  comment: string;
} {
  const wrong = (message: string) => new ApiError('validation_failed', message);
  if (text.includes('PRIVATE KEY')) {
    throw wrong('this is a private key; keep it to yourself and paste the file that ends in .pub');
  }
  if (/[\r\n]/.test(text)) throw wrong('paste one key, which is one line');
  const parsed = ssh2.utils.parseKey(text);
  if (parsed instanceof Error || Array.isArray(parsed)) throw wrong('this is not an SSH public key');
  if (parsed.isPrivateKey()) throw wrong('this is a private key');
  const { type } = parsed;
  if (!/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521))$/.test(type)) {
    throw wrong(`keys of the type ${type} are not supported; use Ed25519, ECDSA or RSA`);
  }
  const blob = parsed.getPublicSSH();
  if (type === 'ssh-rsa' && rsaBits(blob) < MIN_RSA_BITS) {
    throw wrong(`an RSA key needs at least ${String(MIN_RSA_BITS)} bits`);
  }
  return {
    type,
    publicKey: blob.toString('base64'),
    fingerprint: fingerprintOf(blob),
    comment: parsed.comment,
  };
}

/** From the modulus, which is the third field of the key. */
function rsaBits(blob: Buffer): number {
  let at = 0;
  let field: Buffer = Buffer.alloc(0);
  for (let index = 0; index < 3; index++) {
    const length = blob.readUInt32BE(at);
    field = blob.subarray(at + 4, at + 4 + length);
    at += 4 + length;
  }
  const start = field.findIndex((byte) => byte !== 0);
  return start < 0 ? 0 : (field.length - start) * 8 - Math.clz32(field[start] ?? 0) + 24;
}
