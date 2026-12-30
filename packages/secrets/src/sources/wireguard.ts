import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
} from 'node:crypto';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { blake2s } from '@noble/hashes/blake2.js';
import { isPrivateAddress } from '@yoke/config';
import type { WireGuardConfig } from '@yoke/contracts';
import { SourceError } from './errors.ts';

export interface WireGuardKeyPair {
  privateKey: string;
  publicKey: string;
}

const rawPublic = (key: KeyObject): Buffer => Buffer.from(key.export({ format: 'jwk' }).x ?? '', 'base64url');

/** A key pair in the form that `wg genkey` and `wg pubkey` print. */
export function createWireGuardKeyPair(): WireGuardKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  return {
    privateKey: Buffer.from(privateKey.export({ format: 'jwk' }).d ?? '', 'base64url').toString('base64'),
    publicKey: rawPublic(publicKey).toString('base64'),
  };
}

// The prefixes of a raw X25519 key in PKCS#8 and in SubjectPublicKeyInfo.
const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const openPrivate = (raw: Buffer): KeyObject =>
  createPrivateKey({ key: Buffer.concat([PKCS8, raw]), format: 'der', type: 'pkcs8' });
const openPublic = (raw: Buffer): KeyObject =>
  createPublicKey({ key: Buffer.concat([SPKI, raw]), format: 'der', type: 'spki' });
const agree = (privateKey: KeyObject, publicKey: Buffer): Buffer =>
  diffieHellman({ privateKey, publicKey: openPublic(publicKey) });

const hash = (...parts: Buffer[]): Buffer => createHash('blake2s256').update(Buffer.concat(parts)).digest();
const hmac = (key: Buffer, ...parts: Buffer[]): Buffer =>
  createHmac('blake2s256', key).update(Buffer.concat(parts)).digest();
/** The first `count` keys that follow from `input`. */
function derive(chain: Buffer, input: Buffer, count: number): Buffer[] {
  const secret = hmac(chain, input);
  const keys: Buffer[] = [];
  for (let index = 1; index <= count; index++) {
    keys.push(hmac(secret, keys.at(-1) ?? Buffer.alloc(0), Buffer.from([index])));
  }
  return keys;
}

const CIPHER = 'chacha20-poly1305';
const TAG = { authTagLength: 16 };
/** Every key here seals one message, so its counter is always zero. */
const NONCE = Buffer.alloc(12);
function seal(key: Buffer, plain: Buffer, bound: Buffer): Buffer {
  const cipher = createCipheriv(CIPHER, key, NONCE, TAG);
  cipher.setAAD(bound, { plaintextLength: plain.length });
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}
function isSealed(key: Buffer, tag: Buffer, bound: Buffer): boolean {
  const cipher = createDecipheriv(CIPHER, key, NONCE, TAG);
  cipher.setAAD(bound, { plaintextLength: 0 });
  cipher.setAuthTag(tag);
  try {
    cipher.final();
    return true;
  } catch {
    return false;
  }
}

const CONSTRUCTION = hash(Buffer.from('Noise_IKpsk2_25519_ChaChaPoly_BLAKE2s'));
const IDENTIFIER = Buffer.from('WireGuard v1 zx2c4 Jason@zx2c4.com');
const RESPONSE_BYTES = 92;

/** Seconds since 1970 in the count of TAI64N. A server ignores what is not later than the last one. */
function timestamp(at: Date): Buffer {
  const stamp = Buffer.alloc(12);
  stamp.writeBigUInt64BE(2n ** 62n + 10n + BigInt(Math.floor(at.getTime() / 1000)), 0);
  stamp.writeUInt32BE((at.getTime() % 1000) * 1_000_000, 8);
  return stamp;
}

export interface HandshakeKeys {
  /** Of the machine that says hello. */
  privateKey: string;
  serverPublicKey: string;
  presharedKey?: string | undefined;
}

/** The first message of WireGuard, and what tells whether an answer to it is right. */
export function startHandshake({ privateKey, serverPublicKey, presharedKey }: HandshakeKeys, now: Date) {
  const own = openPrivate(Buffer.from(privateKey, 'base64'));
  const ownPublic = rawPublic(createPublicKey(own));
  const server = Buffer.from(serverPublicKey, 'base64');
  const fresh = generateKeyPairSync('x25519');
  const freshPublic = rawPublic(fresh.publicKey);

  let bound = hash(hash(CONSTRUCTION, IDENTIFIER), server);
  let [chain = CONSTRUCTION] = derive(CONSTRUCTION, freshPublic, 1);
  bound = hash(bound, freshPublic);
  let key: Buffer | undefined;
  const mix = (secret: Buffer): Buffer => {
    [chain = chain, key] = derive(chain, secret, 2);
    return key ?? chain;
  };
  const sealedOwn = seal(mix(agree(fresh.privateKey, server)), ownPublic, bound);
  bound = hash(bound, sealedOwn);
  const sealedTime = seal(mix(agree(own, server)), timestamp(now), bound);
  bound = hash(bound, sealedTime);

  const sender = randomBytes(4);
  const head = Buffer.concat([Buffer.from([1, 0, 0, 0]), sender, freshPublic, sealedOwn, sealedTime]);
  const macKey = hash(Buffer.from('mac1----'), server);
  const mac = Buffer.from(blake2s(head, { key: macKey, dkLen: 16 }));
  const message = Buffer.concat([head, mac, Buffer.alloc(16)]);

  /** `other_key`: it knows the machine, and does not share the preshared key. */
  const read = (answer: Buffer): 'accepted' | 'other_key' | 'busy' | 'unrelated' => {
    if (answer[0] === 3 && answer.subarray(4, 8).equals(sender)) return 'busy';
    if (answer[0] !== 2 || answer.length !== RESPONSE_BYTES || !answer.subarray(8, 12).equals(sender)) {
      return 'unrelated';
    }
    const theirs = answer.subarray(12, 44);
    let then = bound;
    let link = chain;
    [link = link] = derive(link, theirs, 1);
    then = hash(then, theirs);
    [link = link] = derive(link, agree(fresh.privateKey, theirs), 1);
    [link = link] = derive(link, agree(own, theirs), 1);
    const shared = presharedKey === undefined ? Buffer.alloc(32) : Buffer.from(presharedKey, 'base64');
    const [, mixed = link, last = link] = derive(link, shared, 3);
    return isSealed(last, answer.subarray(44, 60), hash(then, mixed)) ? 'accepted' : 'other_key';
  };
  return { message, read };
}

const RETRY_MS = 1_500;
const TRIES = 3;

/**
 * Greets a WireGuard server as one of its machines would, and opens no tunnel. Nothing comes back from a
 * server that does not know the key, so every silence looks the same. Rejects with a `SourceError`.
 */
export async function greetWireGuardServer(
  { endpoint, serverPublicKey }: Pick<WireGuardConfig, 'endpoint' | 'serverPublicKey'>,
  keys: Omit<HandshakeKeys, 'serverPublicKey'>,
  { allowPrivate, now }: { allowPrivate: boolean; now: () => Date },
): Promise<void> {
  const split = endpoint.lastIndexOf(':');
  const { address, family } = await resolve(endpoint.slice(0, split));
  if (!allowPrivate && isPrivateAddress(address)) {
    throw new SourceError('this installation does not allow the address of the server');
  }
  const socket = createSocket(family === 6 ? 'udp6' : 'udp4');
  let timer: NodeJS.Timeout | undefined;
  try {
    const answer = await new Promise<string>((resolvePromise) => {
      let attempts: ReturnType<typeof startHandshake>[] = [];
      const send = () => {
        if (attempts.length === TRIES) {
          resolvePromise('silent');
          return;
        }
        let attempt;
        try {
          attempt = startHandshake({ ...keys, serverPublicKey }, now());
        } catch {
          resolvePromise('no_key');
          return;
        }
        attempts = [...attempts, attempt];
        socket.send(attempt.message, Number(endpoint.slice(split + 1)), address);
        timer = setTimeout(send, RETRY_MS);
      };
      socket.on('message', (message) => {
        try {
          const known = attempts.map(({ read }) => read(message)).find((result) => result !== 'unrelated');
          if (known !== undefined) resolvePromise(known);
        } catch {
          // Anybody can send something here, also a key that nothing can be agreed on with.
        }
      });
      socket.once('error', () => {
        resolvePromise('silent');
      });
      send();
    });
    if (answer === 'accepted') return;
    if (answer === 'no_key') throw new SourceError('the public key of the server is not a valid key');
    if (answer === 'other_key') throw new SourceError('the server has another preshared key');
    if (answer === 'busy') throw new SourceError('the server is too busy to answer; try again in a moment');
    throw new SourceError(
      'the server did not answer. It says nothing to a key that it does not know: add the machines to it, ' +
        'and let UDP through to its port',
    );
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}

async function resolve(host: string): Promise<{ address: string; family: number }> {
  if (isIP(host) !== 0) return { address: host, family: isIP(host) };
  try {
    return await lookup(host);
  } catch {
    throw new SourceError('the name of the server does not exist');
  }
}
