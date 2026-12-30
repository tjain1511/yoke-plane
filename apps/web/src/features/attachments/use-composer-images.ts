import { type Attachment, type HarnessModelsView, ImageMediaType } from '@yoke/contracts';
import { type ClipboardEvent, useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react';
import { ApiError, type ApiErrorCode, errorMessage } from '../../api/api-error.ts';
import { formatBytes, sentence } from '../../lib/format.ts';
import { useServices } from '../../services.tsx';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { modelLabel, modelTakesImages } from '../models/models.ts';
import {
  addImages,
  type DraftImage,
  draftImages,
  giveBackImages,
  moveImages,
  removeImage,
  subscribeToImages,
  takeImages,
} from './image-drafts.ts';

export const IMAGE_TYPES: readonly string[] = ImageMediaType.options;

/** Another try with the same file would end the same way. */
const FINAL: ReadonlySet<ApiErrorCode> = new Set([
  'image_too_large',
  'image_type_not_supported',
  'not_allowed_by_policy',
  'forbidden',
]);

export interface ComposerImagesOptions {
  draftKey: string;
  org: string;
  projectId: string | undefined;
  /** What the harness takes, once it is known. */
  view: HarnessModelsView | undefined;
  model: string | null;
  /** False where this person cannot write. */
  enabled?: boolean;
}

/** The images of a composer, for the controls in it and for the page that sends them. */
export interface ComposerImages {
  items: readonly DraftImage[];
  /** Why no image can be sent here, or null. */
  unavailable: string | null;
  /** Why the message cannot be sent with these images now, or null. */
  problem: string | null;
  /** What was wrong with files that were not added. */
  notice: string | null;
  /** Files are being dragged over the page. */
  dropping: boolean;
  add: (files: readonly File[]) => void;
  remove: (key: string) => void;
  onPaste: (event: ClipboardEvent) => void;
  /** Empties the composer and returns what to send. */
  take: () => Attachment[];
  giveBack: (attachments: readonly Attachment[]) => void;
  /** Deletes what no message was sent with. */
  discard: (attachments: readonly Attachment[]) => void;
  moveTo: (draftKey: string) => void;
}

function whyUnavailable(view: HarnessModelsView | undefined, model: string | null): string | null {
  if (!view) return null;
  if (!view.images.allowed) return 'The settings do not allow images.';
  if (!view.images.accepted) return `${HARNESS_NAMES[view.harness]} cannot take images.`;
  if (modelTakesImages(view, model)) return null;
  return `${model === null ? 'The default model' : modelLabel(view, model)} cannot take images. Choose another model.`;
}

const countOf = (count: number) => `${String(count)} image${count === 1 ? '' : 's'}`;

/** Splits files into those that can be uploaded, and sentences about the others. */
function sort(files: readonly File[], room: number, limits: HarnessModelsView['images'] | undefined) {
  const problems: string[] = [];
  const fitting: File[] = [];
  for (const file of files) {
    const name = file.name === '' ? 'The file' : file.name;
    if (!IMAGE_TYPES.includes(file.type)) {
      problems.push(`${name} is not a PNG, JPEG, WebP or GIF image.`);
    } else if (limits && file.size > limits.maxBytes) {
      const size = formatBytes(file.size);
      problems.push(`${name} has ${size}. An image can have up to ${formatBytes(limits.maxBytes)}.`);
    } else fitting.push(file);
  }
  if (limits && fitting.length > room) {
    problems.push(`A message can have up to ${countOf(limits.maxPerMessage)}.`);
    fitting.length = Math.max(room, 0);
  }
  return { fitting, problems };
}

function whyNotNow(items: readonly DraftImage[], unavailable: string | null, limit = Infinity) {
  if (items.length === 0) return null;
  if (unavailable !== null) return `${unavailable} Remove the images to send the message.`;
  if (items.length > limit) return `A message can have up to ${countOf(limit)}. Remove some.`;
  if (items.some(({ error }) => error !== null)) return 'Remove the images that were not uploaded.';
  return items.some(({ attachment }) => !attachment) ? 'The images are still being uploaded.' : null;
}

const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') === true;

export function useComposerImages(options: ComposerImagesOptions): ComposerImages {
  const { draftKey, org, projectId, view, model, enabled = true } = options;
  const { api } = useServices();
  const items = useSyncExternalStore(subscribeToImages, () => draftImages(draftKey));
  const [notice, setNotice] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const unavailable = whyUnavailable(view, model);
  const limits = view?.images;

  const add = (files: readonly File[]) => {
    if (files.length === 0) return;
    if (unavailable !== null) {
      setNotice(unavailable);
      return;
    }
    const { fitting, problems } = sort(files, (limits?.maxPerMessage ?? Infinity) - items.length, limits);
    setNotice(problems.length > 0 ? problems.join(' ') : null);
    addImages(
      draftKey,
      fitting,
      (file, signal) => api.uploadImage(org, file, projectId, signal),
      (error) => ({
        message: sentence(errorMessage(error)),
        canRetry: !(error instanceof ApiError && FINAL.has(error.code)),
      }),
    );
  };

  const discard = (attachments: readonly Attachment[]) => {
    // One that stays behind is deleted by the server after a while.
    for (const { id } of attachments) api.deleteImage(org, id).catch(() => undefined);
  };

  // The whole page takes them: next to the composer, the browser would leave the page and open the file.
  const onDrag = useEffectEvent((event: DragEvent) => {
    if (!enabled || !hasFiles(event)) return;
    event.preventDefault();
    setDropping(event.type === 'dragover');
    if (event.type === 'drop') add([...(event.dataTransfer?.files ?? [])]);
  });
  useEffect(() => {
    const listen = (event: DragEvent) => {
      // Also said for every element that the pointer leaves on its way.
      if (event.type !== 'dragleave' || !event.relatedTarget) onDrag(event);
    };
    const types = ['dragover', 'dragleave', 'drop'] as const;
    for (const type of types) window.addEventListener(type, listen);
    return () => {
      for (const type of types) window.removeEventListener(type, listen);
    };
  }, []);

  return {
    items,
    unavailable,
    problem: whyNotNow(items, unavailable, limits?.maxPerMessage),
    notice,
    dropping,
    add,
    remove: (key) => {
      setNotice(null);
      const attachment = removeImage(draftKey, key);
      if (attachment) discard([attachment]);
    },
    onPaste: (event) => {
      const { clipboardData } = event;
      const files = [...clipboardData.files];
      // Programs offer a picture of copied text too. The text is what was meant.
      if (!enabled || files.length === 0 || clipboardData.getData('text/plain') !== '') return;
      event.preventDefault();
      add(files);
    },
    take: () => {
      setNotice(null);
      return takeImages(draftKey);
    },
    giveBack: (attachments) => {
      giveBackImages(draftKey, attachments);
    },
    discard,
    moveTo: (to) => {
      moveImages(draftKey, to);
    },
  };
}
