import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AttachmentStore,
  createSession,
  createUpload,
  databaseAttachmentStore as store,
  deleteUpload,
  getAttachment,
  imagesToSend,
  listMessages,
  postMessage,
  purgeUnsentUploads,
  type Trx,
  withTenant,
} from './index.ts';
import { createMigratedDatabase, loadTenants, type MigratedDatabase, sessionInput } from './testing.ts';
import type { TestTenant } from './testing.ts';

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
const now = new Date();
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
});
afterAll(() => db.drop());

const inAcme = <T>(work: (trx: Trx) => Promise<T>) => withTenant(db.app, acme, work);
const upload = (name: string, content = name, at = now, tenant = acme) =>
  withTenant(db.app, tenant, (trx) =>
    createUpload(trx, tenant, store, {
      ...{ name, mediaType: 'image/png', width: 2, height: 3, now: at },
      content: Buffer.from(content),
    }),
  );
const newSession = async () =>
  (await inAcme((trx) => createSession(trx, acme, sessionInput(acme, now)))).session.id;
const send = (sessionId: string, ids: string[]) =>
  inAcme(async (trx) => {
    const attachments = await imagesToSend(trx, acme, store, { ids, sessionId, now });
    return attachments && (await postMessage(trx, acme, { sessionId, body: '', attachments, now })).message;
  });
const read = (id: string, range?: Parameters<AttachmentStore['read']>[3]) =>
  inAcme(async (trx) => {
    const content = await store.read(trx, acme, id, range);
    return content && Buffer.from(content).toString();
  });
const count = async (table: string) => {
  const { rows } = await sql<{ n: number }>`select count(*) as n from ${sql.table(table)}`.execute(db.owner);
  return rows[0]?.n;
};

describe('images', () => {
  it('come back with their message, in the order they were sent in', async () => {
    const sessionId = await newSession();
    const [a, b] = [await upload('a.png'), await upload('b.png')];
    expect(a).toMatchObject({ name: 'a.png', mediaType: 'image/png', bytes: 5, width: 2, height: 3 });
    const message = await send(sessionId, [b.id, a.id]);
    expect(message?.attachments).toEqual([b, a]);
    expect(await inAcme((trx) => listMessages(trx, acme, { sessionId }))).toEqual([message]);
    expect(await read(a.id)).toBe('a.png');
    expect(await read(a.id, { offset: 2, length: 2 })).toBe('pn');
    expect(await read(a.id, { offset: 5, length: 9 })).toBe('');
    // A message that has none does not say anything about them.
    const { message: plain } = await inAcme((trx) => postMessage(trx, acme, { sessionId, body: 'x', now }));
    expect(plain).not.toHaveProperty('attachments');
  });

  it('can be sent again in their session, and nowhere else', async () => {
    const [sessionId, other] = [await newSession(), await newSession()];
    const image = await upload('a.png');
    await send(sessionId, [image.id]);
    const again = await send(sessionId, [image.id]);
    const copy = again?.attachments?.[0];
    expect(copy).toEqual({ ...image, id: copy?.id });
    expect(copy?.id).not.toBe(image.id);
    expect(await read(copy?.id ?? '')).toBe('a.png');

    expect(await send(other, [image.id])).toBeUndefined();
    const foreign = await upload('g.png', 'g', now, globex);
    expect(await send(other, [foreign.id])).toBeUndefined();
    expect(await inAcme((trx) => getAttachment(trx, acme, { id: image.id, sessionId: other }))).toBe(
      undefined,
    );
    const { rows } = await sql<{ id: string }>`
      select user_id as id from memberships
      where organization_id = ${acme.organizationId} and user_id <> ${acme.userId} limit 1`.execute(db.owner);
    const colleague = { ...acme, userId: rows[0]?.id ?? '' };
    const mine = await upload('mine.png');
    const taken = await inAcme((trx) => imagesToSend(trx, colleague, store, { ids: [mine.id], now }));
    expect(taken).toBeUndefined();
    expect(await inAcme((trx) => deleteUpload(trx, colleague, mine.id))).toBe(false);
  });

  it('are deleted with what they belong to, and when they were never sent', async () => {
    await purgeUnsentUploads(db.app, new Date(now.getTime() + 1));
    const sessionId = await newSession();
    const [sent, removed] = [await upload('sent.png'), await upload('removed.png')];
    await send(sessionId, [sent.id]);
    // What was sent is part of the conversation.
    expect(await inAcme((trx) => deleteUpload(trx, acme, sent.id))).toBe(false);
    expect(await inAcme((trx) => deleteUpload(trx, acme, removed.id))).toBe(true);
    expect(await read(removed.id)).toBeUndefined();

    const old = await upload('old.png', 'old', new Date(now.getTime() - 1_000));
    const recent = await upload('recent.png');
    expect(await purgeUnsentUploads(db.app, now)).toBe(1);
    expect(await read(old.id)).toBeUndefined();
    expect(await read(recent.id)).toBe('recent.png');

    const before = await count('attachment_contents');
    await sql`delete from messages where session_id = ${sessionId}`.execute(db.owner);
    expect(await read(sent.id)).toBeUndefined();
    expect(await count('attachment_contents')).toBe((before ?? 0) - 1);
    expect(await count('attachments')).toBe(await count('attachment_contents'));
  });

  it('cannot be larger than the hard limit, whatever the api lets through', async () => {
    await expect(upload('big.png', 'x'.repeat(10 * 1024 * 1024 + 1))).rejects.toThrow(/check constraint/);
  });
});
