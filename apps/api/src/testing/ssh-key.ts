import ssh2 from 'ssh2';

/**
 * A new Ed25519 key. `ssh2` drops the leading zero bytes of a public key that it generates, so one of 256 is
 * too short and cannot be read by anybody, itself included.
 */
export function newSshKey(comment = 'laptop'): { public: string; private: string } {
  for (;;) {
    const key = ssh2.utils.generateKeyPairSync('ed25519', { comment });
    if (!(ssh2.utils.parseKey(key.private) instanceof Error)) return key;
  }
}
