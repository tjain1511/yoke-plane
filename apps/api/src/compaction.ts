import { compactCommand, type HarnessKind, type PostMessage } from '@yoke/contracts';
import { getHarnessAdapter } from '@yoke/harness-adapters';
import { ApiError } from './http/errors.ts';

type Asked = Pick<PostMessage, 'body' | 'attachmentIds' | 'about'>;

const refuse = (message: string) => new ApiError('compaction_not_supported', message);

/**
 * Refuses a `/compact` that the harness of the session has no way for. Sent on, the model would read it as
 * words, and answer as if it had done something.
 */
export function requireCompaction(
  harness: HarnessKind,
  { body, attachmentIds = [], about }: Asked,
): void {
  const asked = compactCommand(body);
  if (!asked) return;
  const { manual, instructions } = getHarnessAdapter(harness).capabilities().compaction;
  if (!manual) {
    throw refuse(
      `the ${harness} harness cannot compact on request; it does so by itself when its context is full`,
    );
  }
  if (asked.instructions !== '' && !instructions) {
    throw refuse(`the ${harness} harness takes no instructions for compacting; send /compact alone`);
  }
  if (attachmentIds.length > 0 || about) throw refuse('/compact goes alone, without an image or a reference');
}
