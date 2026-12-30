import type { Attachment } from '@yoke/contracts';

/** An image in a composer. It is uploaded as soon as it is added; without attachment or error it still is. */
export interface DraftImage {
  key: string;
  name: string;
  /** Shows the picture on this page. */
  src: string;
  attachment: Attachment | null;
  error: string | null;
  /** Null where trying again cannot help. */
  retry: (() => void) | null;
}

export type Upload = (file: File, signal: AbortSignal) => Promise<Attachment>;
/** What went wrong, and whether another try may go better. */
export type Explain = (error: unknown) => { message: string; canRetry: boolean };

/** Like the text of a draft: kept per composer while the page is open, whichever page shows it. */
const drafts = new Map<string, readonly DraftImage[]>();
const NONE: readonly DraftImage[] = [];
const listeners = new Set<() => void>();
const uploads = new Map<string, AbortController>();
/** Pictures by the ID of their attachment. A message shows them before the server has them to give. */
const previews = new Map<string, string>();

/** The server takes a few at once from one person. */
const AT_ONCE = 3;
const waiting: (() => Promise<void>)[] = [];
let running = 0;

export const draftImages = (draftKey: string) => drafts.get(draftKey) ?? NONE;
export const previewOf = (attachmentId: string) => previews.get(attachmentId);

export function subscribeToImages(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function write(draftKey: string, images: readonly DraftImage[]) {
  if (images.length === 0) drafts.delete(draftKey);
  else drafts.set(draftKey, images);
  for (const listener of listeners) listener();
}

/** Wherever it is by now: a draft moves to the session that was started with it. */
function patch(key: string, change: Partial<DraftImage>) {
  for (const [draftKey, images] of drafts) {
    if (!images.some((image) => image.key === key)) continue;
    write(
      draftKey,
      images.map((image) => (image.key === key ? { ...image, ...change } : image)),
    );
    return;
  }
}

function next() {
  if (running >= AT_ONCE) return;
  const start = waiting.shift();
  if (!start) return;
  running += 1;
  void start().finally(() => {
    running -= 1;
    next();
  });
}

function enqueue(key: string, src: string, file: File, upload: Upload, explain: Explain) {
  const control = new AbortController();
  uploads.set(key, control);
  const isRemoved = () => control.signal.aborted;
  waiting.push(async () => {
    if (isRemoved()) return;
    try {
      const attachment = await upload(file, control.signal);
      previews.set(attachment.id, src);
      patch(key, { attachment });
    } catch (error) {
      if (isRemoved()) return;
      const { message, canRetry } = explain(error);
      const retry = () => {
        patch(key, { error: null, retry: null });
        enqueue(key, src, file, upload, explain);
      };
      patch(key, { error: message, retry: canRetry ? retry : null });
    } finally {
      if (uploads.get(key) === control) uploads.delete(key);
    }
  });
  next();
}

export function addImages(draftKey: string, files: readonly File[], upload: Upload, explain: Explain) {
  const added = files.map((file) => ({
    file,
    image: {
      key: crypto.randomUUID(),
      name: file.name === '' ? 'image' : file.name,
      src: URL.createObjectURL(file),
      ...{ attachment: null, error: null, retry: null },
    },
  }));
  write(draftKey, [...draftImages(draftKey), ...added.map(({ image }) => image)]);
  for (const { file, image } of added) enqueue(image.key, image.src, file, upload, explain);
}

/** Returns the attachment that nothing needs any more, if it was uploaded already. */
export function removeImage(draftKey: string, key: string): Attachment | null {
  const image = draftImages(draftKey).find((image) => image.key === key);
  if (!image) return null;
  uploads.get(key)?.abort();
  write(
    draftKey,
    draftImages(draftKey).filter((other) => other !== image),
  );
  if (image.attachment) previews.delete(image.attachment.id);
  URL.revokeObjectURL(image.src);
  return image.attachment;
}

/** Empties the draft and returns what a message can be sent with. */
export function takeImages(draftKey: string): Attachment[] {
  const attachments = draftImages(draftKey).flatMap(({ attachment }) => attachment ?? []);
  if (drafts.has(draftKey)) write(draftKey, NONE);
  return attachments;
}

/** Puts images of a message that was not sent back, before those that were added since. */
export function giveBackImages(draftKey: string, attachments: readonly Attachment[]) {
  if (attachments.length === 0) return;
  const images = attachments.map((attachment) => ({
    key: attachment.id,
    name: attachment.name,
    src: previews.get(attachment.id) ?? '',
    ...{ attachment, error: null, retry: null },
  }));
  write(draftKey, [...images, ...draftImages(draftKey)]);
}

export function moveImages(from: string, to: string) {
  const images = draftImages(from);
  if (images.length === 0) return;
  write(from, NONE);
  write(to, [...draftImages(to), ...images]);
}

export function clearImages() {
  for (const control of uploads.values()) control.abort();
  waiting.length = 0;
  const shown = [...drafts.values()].flatMap((images) => images.map(({ src }) => src));
  for (const src of new Set([...shown, ...previews.values()])) URL.revokeObjectURL(src);
  previews.clear();
  drafts.clear();
  for (const listener of listeners) listener();
}
