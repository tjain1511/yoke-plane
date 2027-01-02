import type { Attachment, Message, MessageAbout, TurnChoice } from '@yoke/contracts';
import { type Selectable, sql } from 'kysely';
import type { Database, TurnTrigger } from '../schema.ts';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId, storableText, toJson } from '../values.ts';
import { attachmentsOf, attachToMessage } from './attachments.ts';
import { enqueueJob } from './jobs.ts';
import { touchSession } from './sessions.ts';
import { createTurn } from './turns.ts';

const toMessage = (row: Selectable<Database['messages']>): Message => ({
  id: row.id,
  seq: row.seq,
  role: row.role,
  body: row.body,
  turnId: row.turn_id,
  ...(row.about && { about: row.about }),
  createdAt: row.created_at.toISOString(),
});

/** The same messages with their images. Those without any keep the form they always had. */
async function withAttachments(trx: Trx, tenant: TenantScope, messages: Message[]): Promise<Message[]> {
  const asked = messages.filter(({ role }) => role === 'user').map(({ id }) => id);
  const images = await attachmentsOf(trx, tenant, asked);
  return messages.map((message) => {
    const attachments = images.get(message.id);
    return attachments ? { ...message, attachments } : message;
  });
}

/** Appends with the session's next number. Locks the session row until the transaction ends. */
export async function appendMessage(
  trx: Trx,
  tenant: TenantScope,
  input: {
    sessionId: string;
    role: Message['role'];
    body: string;
    turnId: string | null;
    about?: MessageAbout | undefined;
  },
): Promise<Message> {
  const { seq } = await trx
    .updateTable('sessions')
    .set((eb) => ({ next_message_seq: eb('next_message_seq', '+', 1) }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', input.sessionId)
    .where('status', '<>', 'deleted')
    .returning(sql<number>`next_message_seq - 1`.as('seq'))
    .executeTakeFirstOrThrow();
  const row = await trx
    .insertInto('messages')
    .values({
      id: newId(),
      organization_id: tenant.organizationId,
      session_id: input.sessionId,
      seq,
      role: input.role,
      body: storableText(input.body),
      turn_id: input.turnId,
      about: input.about ? toJson(input.about) : null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return toMessage(row);
}

/** In order. Without `limit`, everything after `afterSeq`. */
export async function listMessages(
  trx: Trx,
  tenant: TenantScope,
  query: { sessionId: string; afterSeq?: number; limit?: number },
): Promise<Message[]> {
  const rows = await trx
    .selectFrom('messages')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', query.sessionId)
    .where('seq', '>', query.afterSeq ?? 0)
    .orderBy('seq')
    .$if(query.limit !== undefined, (qb) => qb.limit(query.limit ?? 0))
    .execute();
  return withAttachments(trx, tenant, rows.map(toMessage));
}

/** The message that started a turn. */
export async function getTurnInput(
  trx: Trx,
  tenant: TenantScope,
  turnId: string,
): Promise<Message | undefined> {
  const row = await trx
    .selectFrom('messages')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .where('role', '=', 'user')
    .orderBy('seq')
    .limit(1)
    .executeTakeFirst();
  return row && (await withAttachments(trx, tenant, [toMessage(row)]))[0];
}

export async function getMessage(trx: Trx, tenant: TenantScope, id: string): Promise<Message | undefined> {
  const row = await trx
    .selectFrom('messages')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .executeTakeFirst();
  return row && (await withAttachments(trx, tenant, [toMessage(row)]))[0];
}

/**
 * Stores a user's message with its queued turn and `turn.dispatch` job, and counts it as activity.
 * All or nothing, because it is one transaction.
 */
export async function postMessage(
  trx: Trx,
  tenant: TenantScope,
  input: {
    sessionId: string;
    body: string;
    /** From `imagesToSend`. */
    attachments?: readonly Attachment[];
    /** The activity that it is about, of the same session. */
    about?: MessageAbout | undefined;
    trigger?: TurnTrigger;
    requestId?: string | undefined;
    /** The model and the mode of the turn. Left out: the harness decides, and asks. */
    uses?: TurnChoice;
    now: Date;
  },
): Promise<{ message: Message; turnId: string }> {
  const { sessionId, requestId, uses, now, attachments = [] } = input;
  const trigger = input.trigger ?? 'user';
  const turn = await createTurn(trx, tenant, { sessionId, trigger, requestId, uses });
  const message = await appendMessage(trx, tenant, {
    sessionId,
    role: 'user',
    body: input.body,
    turnId: turn.id,
    about: input.about,
  });
  await attachToMessage(trx, tenant, { sessionId, id: message.id }, attachments);
  await enqueueJob(trx, tenant, {
    kind: 'turn.dispatch',
    key: turn.id,
    payload: { sessionId, turnId: turn.id, ...(requestId !== undefined && { requestId }) },
    runAt: now,
  });
  await touchSession(trx, tenant, sessionId, now);
  return {
    message: attachments.length > 0 ? { ...message, attachments: [...attachments] } : message,
    turnId: turn.id,
  };
}
