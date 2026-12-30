/**
 * A source gave no value. The message is for users and follows the name of the source, so it holds
 * nothing that the source sent.
 */
export class SourceError extends Error {
  override readonly name = 'SourceError';
}
