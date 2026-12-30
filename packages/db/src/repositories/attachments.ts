import type { Attachment, ImageMediaType } from '@yoke/contracts';
import { type Selectable, sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database } from '../schema.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newId, storableText } from '../values.ts';

/**
 * Where the bytes of images are. Everything else about an image stays in `attachments`. An object store
 * that takes the place of the database also has to delete what is no longer in there (ADR 0028).
 */
export interface AttachmentStore {
  put(trx: Trx, tenant: TenantScope, id: string, content: Uint8Array): Promise<void>;
  /** From `offset`, at most `length` bytes; all of them without a range. */
  read(
    trx: Trx,
    tenant: TenantScope,
    id: string,
    range?: { offset: number; length: number },
  ): Promise<Uint8Array | undefined>;
  copy(trx: Trx, tenant: TenantScope, from: string, to: string): Promise<void>;
}

/** Deleting the row of an image deletes its bytes too. */
export const databaseAttachmentStore: AttachmentStore = {
  async put(trx, tenant, id, content) {
    await trx
      .insertInto('attachment_contents')
      .values({
        attachment_id: id,
        organization_id: tenant.organizationId,
        content: Buffer.from(content.buffer, content.byteOffset, content.byteLength),
      })
      .execute();
  },
  async read(trx, tenant, id, range) {
    const row = await trx
      .selectFrom('attachment_contents')
      .select(
        range
          ? sql<Buffer>`substring(content from ${range.offset + 1}::integer for ${range.length}::integer)`.as(
              'content',
            )
          : 'content',
      )
      .where('organization_id', '=', tenant.organizationId)
      .where('attachment_id', '=', id)
      .executeTakeFirst();
    return row?.content;
  },
  async copy(trx, tenant, from, to) {
    await trx
      .insertInto('attachment_contents')
      .columns(['attachment_id', 'organization_id', 'content'])
      .expression((eb) =>
        eb
          .selectFrom('attachment_contents')
          .select([sql<string>`${to}::uuid`.as('attachment_id'), 'organization_id', 'content'])
          .where('organization_id', '=', tenant.organizationId)
          .where('attachment_id', '=', from),
      )
      .execute();
  },
};

const toAttachment = (row: Selectable<Database['attachments']>): Attachment => ({
  id: row.id,
  name: row.name,
  mediaType: row.media_type,
  bytes: row.bytes,
  width: row.width,
  height: row.height,
});

export interface NewUpload {
  name: string;
  mediaType: ImageMediaType;
  width: number;
  height: number;
  content: Uint8Array;
  now: Date;
}

/** Stores an image of the caller that belongs to no message yet. */
export async function createUpload(
  trx: Trx,
  ctx: TenantContext,
  store: AttachmentStore,
  { name, mediaType, width, height, content, now }: NewUpload,
): Promise<Attachment> {
  const attachment = {
    id: newId(),
    name: storableText(name),
    mediaType,
    bytes: content.length,
    width,
    height,
  };
  await insert(trx, ctx, attachment, now);
  await store.put(trx, ctx, attachment.id, content);
  return attachment;
}

async function insert(trx: Trx, ctx: TenantContext, attachment: Attachment, now: Date): Promise<void> {
  const { mediaType, ...rest } = attachment;
  await trx
    .insertInto('attachments')
    .values({
      ...rest,
      media_type: mediaType,
      organization_id: ctx.organizationId,
      uploaded_by: ctx.userId,
      session_id: null,
      message_id: null,
      position: null,
      created_at: now,
    })
    .execute();
}

/** How many uploads of the caller wait for a message. */
export async function countUnsentUploads(trx: Trx, ctx: TenantContext): Promise<number> {
  const { count } = await trx
    .selectFrom('attachments')
    .select(({ fn }) => fn.countAll<number>().as('count'))
    .where('organization_id', '=', ctx.organizationId)
    .where('uploaded_by', '=', ctx.userId)
    .where('message_id', 'is', null)
    .executeTakeFirstOrThrow();
  return count;
}

/** Deletes an upload of the caller that no message was sent with. */
export async function deleteUpload(trx: Trx, ctx: TenantContext, id: string): Promise<boolean> {
  const { numDeletedRows } = await trx
    .deleteFrom('attachments')
    .where('organization_id', '=', ctx.organizationId)
    .where('id', '=', id)
    .where('uploaded_by', '=', ctx.userId)
    .where('message_id', 'is', null)
    .executeTakeFirst();
  return numDeletedRows > 0n;
}

/**
 * The images for a new message, locked and in the order of `ids`: uploads of the caller that were not
 * sent yet, and copies of images that this session already has, so that a message can be sent again.
 * Undefined when one of them is neither.
 */
export async function imagesToSend(
  trx: Trx,
  ctx: TenantContext,
  store: AttachmentStore,
  input: { ids: readonly string[]; sessionId?: string; now: Date },
): Promise<Attachment[] | undefined> {
  if (input.ids.length === 0) return [];
  const rows = await trx
    .selectFrom('attachments')
    .selectAll()
    .where('organization_id', '=', ctx.organizationId)
    .where('id', 'in', input.ids)
    .orderBy('id')
    .forUpdate()
    .execute();
  const images: Attachment[] = [];
  for (const id of input.ids) {
    const row = rows.find((one) => one.id === id);
    if (!row) return undefined;
    if (row.message_id === null && row.uploaded_by === ctx.userId) {
      images.push(toAttachment(row));
    } else if (row.session_id !== null && row.session_id === input.sessionId) {
      const copy = { ...toAttachment(row), id: newId() };
      await insert(trx, ctx, copy, input.now);
      await store.copy(trx, ctx, id, copy.id);
      images.push(copy);
    } else return undefined;
  }
  return images;
}

/** Gives images from `imagesToSend` to their message. */
export async function attachToMessage(
  trx: Trx,
  tenant: TenantScope,
  message: { sessionId: string; id: string },
  images: readonly Attachment[],
): Promise<void> {
  for (const [position, { id }] of images.entries()) {
    const { numUpdatedRows } = await trx
      .updateTable('attachments')
      .set({ session_id: message.sessionId, message_id: message.id, position })
      .where('organization_id', '=', tenant.organizationId)
      .where('id', '=', id)
      .where('message_id', 'is', null)
      .executeTakeFirst();
    if (numUpdatedRows !== 1n) throw new Error('an image of the message is missing');
  }
}

/** The images of messages, by message, each in their order. */
export async function attachmentsOf(
  trx: Trx,
  tenant: TenantScope,
  messageIds: readonly string[],
): Promise<Map<string, Attachment[]>> {
  const byMessage = new Map<string, Attachment[]>();
  if (messageIds.length === 0) return byMessage;
  const rows = await trx
    .selectFrom('attachments')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('message_id', 'in', messageIds)
    .orderBy('position')
    .execute();
  for (const row of rows) {
    if (row.message_id === null) continue;
    byMessage.set(row.message_id, [...(byMessage.get(row.message_id) ?? []), toAttachment(row)]);
  }
  return byMessage;
}

/** An image of a session. Check that the caller may read the session first. */
export async function getAttachment(
  trx: Trx,
  tenant: TenantScope,
  { id, sessionId }: { id: string; sessionId: string },
): Promise<Attachment | undefined> {
  const row = await trx
    .selectFrom('attachments')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .where('session_id', '=', sessionId)
    .executeTakeFirst();
  return row && toAttachment(row);
}

/** Deletes uploads of all organizations from before a time that were never sent. */
export async function purgeUnsentUploads(db: Db, before: Date, limit = 500): Promise<number> {
  const { rows } = await sql<{ purged: number }>`
    select purge_unsent_attachments(${before}, ${limit}) as purged`.execute(db);
  return rows[0]?.purged ?? 0;
}
