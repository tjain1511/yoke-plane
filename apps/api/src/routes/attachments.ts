import { Readable } from 'node:stream';
import { type Attachment, Id, type ImageMediaType, MAX_IMAGE_SIDE, UploadQuery } from '@yoke/contracts';
import {
  countUnsentUploads,
  createUpload,
  deleteUpload,
  getAttachment,
  getProject,
  type TenantContext,
} from '@yoke/db';
import { reachesProject, readImageInfo } from '@yoke/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError, notFound } from '../http/errors.ts';
import {
  readableSession,
  requirePermission,
  runInTenant,
  sessionIdOf,
  stayMember,
  type TenantCall,
  type TenantRoutes,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { requireImagesAllowed, requireImageSize, tooLarge } from '../images.ts';
import { loadSettings } from '../settings.ts';

const AttachmentParams = z.object({ attachmentId: Id });

/** Uploads of one person that wait for a message. They are deleted after a day. */
const MAX_UNSENT = 60;
/** Bodies of one person that this process holds in memory at once. */
const MAX_AT_ONCE = 6;
const UPLOAD_LIMIT_MS = 120_000;

const EXTENSIONS: Record<ImageMediaType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** Images that people send with messages: put here first, then named by the message (ADR 0028). */
export function registerAttachmentRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'attachments'>,
): void {
  const { config, attachments: store } = deps;
  const uploading = new Map<string, number>();

  const settingsFor = async (call: TenantCall, projectId: string | undefined) => {
    requirePermission(call, 'session.message');
    const { trx, ctx } = call;
    if (projectId !== undefined) {
      const project = reachesProject(ctx, projectId) && (await getProject(trx, ctx, projectId));
      if (!project) throw notFound('project');
    }
    return loadSettings(trx, ctx, config, { projectId, userId: ctx.userId });
  };

  const upload = async (request: FastifyRequest, reply: FastifyReply): Promise<Attachment> => {
    const { name, projectId } = parse(UploadQuery, request.query);
    // Who may upload what is known before a byte is read, and no transaction is open while they arrive.
    const { limit, scope, ctx } = await runInTenant(deps, request, reply, async (call) => {
      const settings = await settingsFor(call, projectId);
      requireImagesAllowed(settings);
      const { value, source } = settings['chat.images.maxBytes'];
      return { limit: value, scope: source, ctx: call.ctx };
    });
    const refuse = () => tooLarge(limit, { setting: 'chat.images.maxBytes', scope });
    if (Number(request.headers['content-length'] ?? 0) > limit) throw refuse();
    const content = await takingTurns(uploading, ctx, () => readBody(request.body, limit, refuse));

    const info = readImageInfo(content);
    if (!info) {
      throw new ApiError('image_type_not_supported', 'only PNG, JPEG, WebP and GIF images can be sent');
    }
    if (Math.max(info.width, info.height) > MAX_IMAGE_SIDE) {
      throw new ApiError(
        'image_too_large',
        `an image may have at most ${String(MAX_IMAGE_SIDE)} pixels on a side`,
        { details: { maxSide: MAX_IMAGE_SIDE, width: info.width, height: info.height } },
      );
    }
    const attachment = await runInTenant(deps, request, reply, async (call) => {
      await stayMember(call);
      const settings = await settingsFor(call, projectId);
      requireImagesAllowed(settings);
      requireImageSize(settings, content.length);
      const { trx, now } = call;
      if ((await countUnsentUploads(trx, call.ctx)) >= MAX_UNSENT) {
        throw new ApiError('quota_exceeded', 'too many images were uploaded and not sent; remove some', {
          details: { limit: MAX_UNSENT },
        });
      }
      return createUpload(trx, call.ctx, store, { name, ...info, content, now });
    });
    reply.code(201);
    return attachment;
  };

  // Its own scope, because the body is not JSON whatever its content type says.
  app.register((scope, _options, done) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_request, body, parsed) => {
      parsed(null, body);
    });
    scope.post('/attachments', upload);
    done();
  });

  app.delete(
    '/attachments/:attachmentId',
    tenant(async (call) => {
      requirePermission(call, 'session.message');
      const { attachmentId } = parse(AttachmentParams, call.request.params);
      if (!(await deleteUpload(call.trx, call.ctx, attachmentId))) throw notFound('image');
      call.reply.code(204);
    }),
  );

  app.get(
    '/sessions/:sessionId/attachments/:attachmentId',
    tenant(async (call) => {
      const { trx, ctx, request, reply } = call;
      const session = await readableSession(call, sessionIdOf(request));
      const { attachmentId: id } = parse(AttachmentParams, request.params);
      const image = await getAttachment(trx, ctx, { id, sessionId: session.id });
      if (!image) throw notFound('image');
      // It never changes, but whether the reader may still see it is asked each time.
      const etag = `"${id}"`;
      reply.headers({ etag, 'cache-control': 'private, no-cache', ...INERT });
      if (request.headers['if-none-match'] === etag) return reply.code(304).send();
      const content = await store.read(trx, ctx, id);
      if (!content) throw notFound('image');
      reply.headers({
        'content-type': image.mediaType,
        'content-disposition': `inline; ${fileName(image)}`,
      });
      return reply.send(Buffer.from(content.buffer, content.byteOffset, content.byteLength));
    }),
  );
}

/** Should a browser ever take the bytes for something else than an image, it can do nothing with them. */
const INERT = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; sandbox",
  'cross-origin-resource-policy': 'same-origin',
};

/** With the ending that belongs to what it is, whatever the file was called. */
function fileName({ name, mediaType }: Attachment): string {
  const ending = EXTENSIONS[mediaType];
  const stem = name.replace(/\.[^.]{0,10}$/, '') || 'image';
  const encoded = encodeURIComponent(`${stem}.${ending}`).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `filename="image.${ending}"; filename*=UTF-8''${encoded}`;
}

async function takingTurns<T>(
  uploading: Map<string, number>,
  { organizationId, userId }: TenantContext,
  work: () => Promise<T>,
): Promise<T> {
  const key = `${organizationId}:${userId}`;
  const others = uploading.get(key) ?? 0;
  if (others >= MAX_AT_ONCE) {
    throw new ApiError('rate_limited', 'too many images are being uploaded at once', {
      details: { retryAfterSeconds: 1 },
    });
  }
  uploading.set(key, others + 1);
  try {
    return await work();
  } finally {
    const left = (uploading.get(key) ?? 1) - 1;
    if (left > 0) uploading.set(key, left);
    else uploading.delete(key);
  }
}

/** Stops at the first byte over the limit, whatever the length that was announced. */
async function readBody(body: unknown, limit: number, tooMuch: () => ApiError): Promise<Buffer> {
  // Fastify gives no stream when there is no body at all.
  if (body === undefined || body === null) return Buffer.alloc(0);
  if (!(body instanceof Readable)) throw new Error('the body of an upload is not a stream');
  const stream = body;
  const timer = setTimeout(() => {
    stream.destroy(new Error('the upload took too long'));
  }, UPLOAD_LIMIT_MS);
  const parts: Buffer[] = [];
  let size = 0;
  try {
    // Not destroyed on the way out: the answer that explains the refusal still has to get through.
    for await (const part of stream.iterator({ destroyOnReturn: false })) {
      const bytes = part as Buffer;
      size += bytes.length;
      if (size > limit) throw tooMuch();
      parts.push(bytes);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError('validation_failed', 'the upload did not arrive completely');
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(parts, size);
}
