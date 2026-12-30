/** The secret cannot be used. The message never contains any part of it. */
export class SecretUnavailableError extends Error {
  override readonly name = 'SecretUnavailableError';
  /**
   * - `missing`: revoked, or not a secret of this organization.
   * - `unreadable`: its key is not in the keyring, or the stored value was changed or moved.
   */
  readonly reason: 'missing' | 'unreadable';
  constructor(reason: 'missing' | 'unreadable') {
    super(reason === 'missing' ? 'the secret does not exist or was revoked' : 'the secret cannot be read');
    this.reason = reason;
  }
}
