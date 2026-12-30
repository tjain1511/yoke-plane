import { z } from 'zod';
import { Id } from './common.ts';

/** The images that people can send to an agent. An SVG is a document that can hold scripts, so it is not one. */
export const ImageMediaType = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export type ImageMediaType = z.infer<typeof ImageMediaType>;

/** What no setting can exceed. The table and the proxy in front of the api know the first one too. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES_PER_MESSAGE = 20;
/** Pixels of the longer side. Vendors refuse larger ones, and decoding them takes a lot of memory. */
export const MAX_IMAGE_SIDE = 8000;

/** An image that somebody uploaded, without its bytes. Those have a route of their own. */
export const Attachment = z.object({
  id: Id,
  /** What the file was called. Only for people to read: nothing is ever stored under it. */
  name: z.string().min(1).max(200),
  /** What its first bytes say, not what the upload claimed. */
  mediaType: ImageMediaType,
  bytes: z.number().int().positive().max(MAX_IMAGE_BYTES),
  width: z.number().int().positive().max(MAX_IMAGE_SIDE),
  height: z.number().int().positive().max(MAX_IMAGE_SIDE),
});
export type Attachment = z.infer<typeof Attachment>;

/** Uploads of the caller, in the order to show them in. One can be sent once, and again in its session. */
export const AttachmentIds = z
  .array(Id)
  .max(MAX_IMAGES_PER_MESSAGE)
  .refine((ids) => new Set(ids).size === ids.length, { error: 'must not name an image twice' });

/** The body of an upload is the image itself. */
export const UploadQuery = z.object({
  name: z.string().trim().min(1).max(200).default('image'),
  /** Whose settings decide what is allowed. They are checked again when the image is sent. */
  projectId: Id.optional(),
});
export type UploadQuery = z.infer<typeof UploadQuery>;

/** What somebody can send to one harness, as far as the settings and the harness say. */
export const ImageOffer = z.object({
  /** The harness has a way to take images. Whether a model does is said with the model. */
  accepted: z.boolean(),
  /** The settings let people send images. */
  allowed: z.boolean(),
  maxBytes: z.number().int().positive(),
  maxPerMessage: z.number().int().positive(),
});
export type ImageOffer = z.infer<typeof ImageOffer>;
