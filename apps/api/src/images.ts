import type { Attachment, HarnessKind, ImageOffer } from '@yoke/contracts';
import { type AttachmentStore, imagesToSend } from '@yoke/db';
import { acceptsImages, type ResolvedSettings } from '@yoke/domain';
import { getHarnessAdapter } from '@yoke/harness-adapters';
import { ApiError, notFound } from './http/errors.ts';
import type { Action } from './http/tenant.ts';
import { refusedBy } from './settings.ts';

/** What somebody can send to a harness, for a client that shows it before anything is uploaded. */
export const offerImages = (settings: ResolvedSettings, harness: HarnessKind): ImageOffer => ({
  accepted: getHarnessAdapter(harness).capabilities().images,
  allowed: settings['chat.images.enabled'].value,
  maxBytes: settings['chat.images.maxBytes'].value,
  maxPerMessage: settings['chat.images.maxPerMessage'].value,
});

export function requireImagesAllowed(settings: ResolvedSettings): void {
  const rule = settings['chat.images.enabled'];
  if (rule.value) return;
  throw refusedBy('not_allowed_by_policy', 'sending images is turned off', 'chat.images.enabled', rule);
}

export function requireImageSize(settings: ResolvedSettings, bytes: number): void {
  const { value: limit, source: scope } = settings['chat.images.maxBytes'];
  if (bytes > limit) throw tooLarge(limit, { setting: 'chat.images.maxBytes', scope });
}

export const tooLarge = (limit: number, details: object = {}): ApiError =>
  new ApiError('image_too_large', `an image may have at most ${String(limit)} bytes`, {
    details: { limit, ...details },
  });

/**
 * The images of a new message, ready to be attached to it. Refuses what the settings do not allow, and
 * what the harness or the model of the turn could not take: the agent must never miss one silently.
 */
export async function chooseImages(
  { trx, ctx, now }: Action,
  store: AttachmentStore,
  settings: ResolvedSettings,
  message: {
    ids: readonly string[] | undefined;
    harness: HarnessKind;
    model: string | null;
    /** Left out for a session that is about to be created. */
    sessionId?: string;
  },
): Promise<Attachment[]> {
  const { ids = [], harness, model, sessionId } = message;
  if (ids.length === 0) return [];
  requireImagesAllowed(settings);
  const { value: limit, source: scope } = settings['chat.images.maxPerMessage'];
  if (ids.length > limit) {
    throw new ApiError('too_many_images', `a message may have at most ${String(limit)} images`, {
      details: { limit, setting: 'chat.images.maxPerMessage', scope },
    });
  }
  const adapter = getHarnessAdapter(harness);
  if (!adapter.capabilities().images) {
    throw new ApiError('images_not_supported', `the ${harness} harness cannot take images`);
  }
  if (!acceptsImages(adapter.models(), model)) {
    throw new ApiError('images_not_supported', `the model “${model ?? 'default'}” cannot take images`);
  }
  const images = await imagesToSend(trx, ctx, store, { ids, now, ...(sessionId && { sessionId }) });
  if (!images) throw notFound('image');
  for (const { bytes } of images) requireImageSize(settings, bytes);
  return images;
}
