import { mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Attachment, ImageMediaType, ImageResult } from '@yoke/contracts';
import type { TurnImage } from '@yoke/harness-adapters';

/** Null: no answer, because the connection was lost or took too long. It is asked again. */
export type ImageAnswer = ImageResult['result'] | null;

export interface ImageFetch {
  images: readonly Attachment[];
  /** A directory for the images of one turn alone. The caller deletes it when the turn is over. */
  directory: string;
  ask: (attachmentId: string, offset: number) => Promise<ImageAnswer>;
  signal: AbortSignal;
  /** How long to go on without any answer. */
  patienceMs?: number;
}

/** What a person can read. Thrown when an image cannot be had. */
export class ImageFetchError extends Error {
  override readonly name = 'ImageFetchError';
}

const EXTENSIONS: Record<ImageMediaType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
const PAUSE_MS = 250;

/**
 * Puts the images of a message into files, one after the other and in parts, so that events of the turn
 * fit in between. The names of the files are made here: what people called theirs is never a path.
 */
export async function fetchImages(options: ImageFetch): Promise<TurnImage[]> {
  const { images, directory } = options;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const files: TurnImage[] = [];
  for (const [index, image] of images.entries()) {
    const { name, mediaType, bytes } = image;
    const path = join(directory, `image-${String(index + 1)}.${EXTENSIONS[mediaType]}`);
    await fetchImage(image, path, options);
    files.push({ path, name, mediaType, bytes });
  }
  return files;
}

async function fetchImage(
  { id, bytes }: Attachment,
  path: string,
  { ask, signal, patienceMs = 60_000 }: ImageFetch,
): Promise<void> {
  const file = await open(path, 'wx', 0o600);
  try {
    let offset = 0;
    let lastAnswerAt = Date.now();
    while (offset < bytes) {
      signal.throwIfAborted();
      const answer = await untilAborted(ask(id, offset), signal);
      if (answer === null) {
        if (Date.now() - lastAnswerAt > patienceMs) {
          throw new ImageFetchError('an image of the message could not be fetched: no answer');
        }
        await sleep(PAUSE_MS, undefined, { signal });
        continue;
      }
      if (!answer.ok) throw new ImageFetchError(`an image of the message is missing: ${answer.error}`);
      const part = Buffer.from(answer.data, 'base64');
      if (part.length === 0 || offset + part.length > bytes) {
        throw new ImageFetchError('an image of the message arrived damaged');
      }
      await file.write(part, 0, part.length, offset);
      offset += part.length;
      lastAnswerAt = Date.now();
    }
  } finally {
    await file.close();
  }
}

/** The turn may be stopped while an answer is on its way. */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let stop: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => {
      reject(new Error('aborted'));
    };
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    if (stop) signal.removeEventListener('abort', stop);
  }
}

export const removeImages = (directory: string): Promise<void> =>
  rm(directory, { recursive: true, force: true });
