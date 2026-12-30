import { createPrivateKey, createPublicKey, generateKeyPair, type KeyObject, sign } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  createFirstIdentityKey,
  type Db,
  type IdentityKeyRecord,
  listIdentityKeys,
  newId,
  rewrapIdentityKey,
} from '@yoke/db';
import type { Clock } from '@yoke/domain';
import { open, rewrapKey, seal, type SecretAddress } from './envelope.ts';
import type { Keyring } from './keyring.ts';

/** A public key as OpenID Connect publishes it. */
export type PublicKey = Record<string, string>;

/** Signs who a session is, for services that trust this installation instead of a stored credential. */
export interface IdentityIssuer {
  /** The `iss` of every token. Its metadata is below `/.well-known/openid-configuration`. */
  issuer: string;
  /** A token that works for a few minutes. `claims` cannot replace the registered ones. */
  issue(token: { subject: string; audience: string; claims: object }): Promise<string>;
  publicKeys(): Promise<PublicKey[]>;
  /**
   * Moves the keys that exist to the current key-encryption key. Call it when a process starts: the old one
   * may be gone when somebody needs a token.
   */
  rewrap(): Promise<void>;
}

/** The `sub` of an identity token. What the other side compares to trust this source and no other. */
export const identitySubject = ({
  organizationId,
  sourceId,
}: {
  organizationId: string;
  sourceId: string;
}): string => `organization:${organizationId}:connection:${sourceId}`;

const TOKEN_SECONDS = 300;
const MAKE_ATTEMPTS = 20;
const MAKE_WAIT_MS = 100;
/** For clocks that are not quite the same. */
const BACKDATE_SECONDS = 30;
/** No organization: the key belongs to the installation. */
const NOBODY = '00000000-0000-0000-0000-000000000000';

const addressOf = (id: string): SecretAddress => ({ organizationId: NOBODY, secretId: id, version: 1 });
const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * An OpenID Connect issuer with a key pair in the database, which it makes when there is none. RS256,
 * because AWS takes nothing else from every issuer.
 */
export function createIdentityIssuer({
  db,
  keyring,
  clock,
  issuer,
}: {
  db: Db;
  keyring: Keyring;
  clock: Clock;
  issuer: string;
}): IdentityIssuer {
  let loaded: Promise<IdentityKeyRecord[]> | undefined;
  let signer: { id: string; key: KeyObject } | undefined;

  const load = async (): Promise<IdentityKeyRecord[]> => {
    let keys = await listIdentityKeys(db);
    // Another process may be making it. Then there is nothing to do but to wait for it.
    for (let attempt = 0; keys.length === 0 && attempt < MAKE_ATTEMPTS; attempt++) {
      if (attempt > 0) await sleep(MAKE_WAIT_MS);
      await createFirstIdentityKey(db, await makeKey(keyring, clock.now()));
      keys = await listIdentityKeys(db);
    }
    if (keys.length === 0) throw new Error('the identity key could not be made');
    return keys;
  };
  /** Kept for as long as the process runs. A failure is not remembered. */
  const all = (): Promise<IdentityKeyRecord[]> => {
    loaded ??= load();
    loaded.catch(() => (loaded = undefined));
    return loaded;
  };

  return {
    issuer,
    async rewrap() {
      for (const { id, sealed } of await listIdentityKeys(db)) {
        if (sealed.keyId === keyring.currentKeyId) continue;
        await rewrapIdentityKey(db, id, rewrapKey(keyring, addressOf(id), sealed));
      }
    },
    publicKeys: async () => (await all()).map(({ publicJwk }) => publicJwk),
    async issue({ subject, audience, claims }) {
      const [newest] = await all();
      if (!newest) throw new Error('there is no identity key');
      signer ??= {
        id: newest.id,
        key: createPrivateKey(open(keyring, addressOf(newest.id), newest.sealed)),
      };
      const now = Math.floor(clock.now().getTime() / 1000);
      const payload = {
        ...claims,
        iss: issuer,
        sub: subject,
        aud: audience,
        iat: now,
        nbf: now - BACKDATE_SECONDS,
        exp: now + TOKEN_SECONDS,
        jti: newId(),
      };
      const text = `${encode({ alg: 'RS256', typ: 'JWT', kid: signer.id })}.${encode(payload)}`;
      return `${text}.${sign('sha256', Buffer.from(text), signer.key).toString('base64url')}`;
    },
  };
}

async function makeKey(keyring: Keyring, createdAt: Date): Promise<IdentityKeyRecord> {
  const id = newId();
  const { privateKey } = await promisify(generateKeyPair)('rsa', { modulusLength: 2048 });
  const { n = '', e = '' } = createPublicKey(privateKey).export({ format: 'jwk' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return {
    id,
    publicJwk: { kty: 'RSA', use: 'sig', alg: 'RS256', kid: id, n, e },
    sealed: seal(keyring, addressOf(id), pem),
    createdAt,
  };
}
