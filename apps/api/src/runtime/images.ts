import { IMAGE_CHUNK_BYTES, type ImageResult, type RuntimeFrame } from '@yoke/contracts';
import { getMachine, getTurn, getTurnInput, type RuntimeBinding, withTenant } from '@yoke/db';
import { isLiveMachine, isTurnActive } from '@yoke/domain';
import type { RuntimeDeps } from './connection.ts';

type Asked = Pick<Extract<RuntimeFrame, { type: 'image.request' }>, 'turnId' | 'attachmentId' | 'offset'>;

/**
 * A part of an image, for a machine that was given the turn whose message has it. No other image can be
 * read from there, not even one of the same session.
 */
export async function answerImageRequest(
  { db, attachments: store }: Pick<RuntimeDeps, 'db' | 'attachments'>,
  binding: RuntimeBinding,
  { turnId, attachmentId, offset }: Asked,
): Promise<ImageResult['result']> {
  return withTenant(db, binding, async (trx) => {
    const machine = await getMachine(trx, binding, binding.machineId);
    const turn = await getTurn(trx, binding, turnId);
    const isGiven =
      turn?.sessionId === binding.sessionId &&
      turn.generation === binding.generation &&
      isTurnActive(turn.status);
    if (!isGiven || !machine || !isLiveMachine(machine.status)) {
      return { ok: false, error: 'the turn does not run on this machine' };
    }
    const message = await getTurnInput(trx, binding, turnId);
    const image = message?.attachments?.find(({ id }) => id === attachmentId);
    if (!image) return { ok: false, error: 'the message of the turn has no such image' };
    if (offset >= image.bytes) return { ok: false, error: 'the image is not that long' };
    const part = await store.read(trx, binding, attachmentId, { offset, length: IMAGE_CHUNK_BYTES });
    if (!part || part.length === 0) return { ok: false, error: 'the image is gone' };
    const data = Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString('base64');
    return { ok: true, data };
  });
}
