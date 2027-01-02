import { type SessionListItem, type SessionStatus, sessionState } from '@yoke/contracts';
import { sql } from 'kysely';
import type { TenantContext, Trx } from '../tenancy.ts';

/** What a list of sessions says besides the sessions. `pinned` and `unread` are about the acting user. */
export type SessionMarks = Pick<
  SessionListItem,
  'pinned' | 'unread' | 'awaitingApproval' | 'state' | 'turnFailure'
>;

/** Pinning again changes nothing. */
export async function pinSession(
  trx: Trx,
  ctx: TenantContext,
  { sessionId, now }: { sessionId: string; now: Date },
): Promise<void> {
  await trx
    .insertInto('session_pins')
    .values({
      organization_id: ctx.organizationId,
      user_id: ctx.userId,
      session_id: sessionId,
      pinned_at: now,
    })
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

export async function unpinSession(trx: Trx, ctx: TenantContext, sessionId: string): Promise<void> {
  await trx
    .deleteFrom('session_pins')
    .where('organization_id', '=', ctx.organizationId)
    .where('user_id', '=', ctx.userId)
    .where('session_id', '=', sessionId)
    .execute();
}

/** Records that the user has the session open now. Never moves backwards. */
export async function markSessionSeen(
  trx: Trx,
  ctx: TenantContext,
  { sessionId, now }: { sessionId: string; now: Date },
): Promise<void> {
  await trx
    .insertInto('session_views')
    .values({
      organization_id: ctx.organizationId,
      user_id: ctx.userId,
      session_id: sessionId,
      seen_at: now,
    })
    .onConflict((conflict) =>
      conflict
        .columns(['organization_id', 'user_id', 'session_id'])
        .doUpdateSet({ seen_at: now })
        .where('session_views.seen_at', '<', now),
    )
    .execute();
}

/** The marks of these sessions, for the acting user. */
export async function getSessionMarks(
  trx: Trx,
  ctx: TenantContext,
  sessionIds: string[],
): Promise<Map<string, SessionMarks>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('sessions as s')
    .leftJoin('session_pins as pin', (join) =>
      join
        .onRef('pin.organization_id', '=', 's.organization_id')
        .onRef('pin.session_id', '=', 's.id')
        .on('pin.user_id', '=', ctx.userId),
    )
    .leftJoin('session_views as view', (join) =>
      join
        .onRef('view.organization_id', '=', 's.organization_id')
        .onRef('view.session_id', '=', 's.id')
        .on('view.user_id', '=', ctx.userId),
    )
    // The turn at work, else one that waits, else the last one.
    .leftJoinLateral(
      (eb) =>
        eb
          .selectFrom('turns as t')
          .select(['t.status', 't.waiting_since', 't.error'])
          .whereRef('t.organization_id', '=', 's.organization_id')
          .whereRef('t.session_id', '=', 's.id')
          .orderBy(
            sql`case when t.status in ('dispatched', 'running', 'awaiting_approval') then 0 when t.status = 'queued' then 1 else 2 end`,
          )
          .orderBy('t.created_at', 'desc')
          .limit(1)
          .as('turn'),
      (join) => join.onTrue(),
    )
    .select((eb) => [
      's.id',
      's.status',
      'turn.status as turnStatus',
      'turn.waiting_since as waitingSince',
      'turn.error as turnError',
      eb('pin.pinned_at', 'is not', null).as('pinned'),
      eb
        .exists(
          eb
            .selectFrom('approvals as a')
            .select('a.id')
            .whereRef('a.session_id', '=', 's.id')
            .where('a.status', '=', 'pending'),
        )
        .as('awaitingApproval'),
      // Nothing for a session that they never opened: `seen_at` is null then. Only turns that the agent
      // ended by itself count, because whoever stops one knows about it.
      eb
        .exists(
          eb
            .selectFrom('turns as t')
            .select('t.id')
            .whereRef('t.session_id', '=', 's.id')
            .where('t.status', 'in', ['completed', 'failed'])
            .whereRef('t.ended_at', '>', 'view.seen_at'),
        )
        .as('unread'),
    ])
    .where('s.organization_id', '=', ctx.organizationId)
    .where('s.id', 'in', sessionIds)
    .where('s.status', 'in', ['open', 'archived'])
    .$narrowType<{ status: SessionStatus }>()
    .execute();
  return new Map(
    rows.map((row) => {
      const awaitingApproval = Boolean(row.awaitingApproval);
      const turn = row.turnStatus && { status: row.turnStatus, waiting: row.waitingSince !== null };
      const state = sessionState(row.status, turn, awaitingApproval);
      return [
        row.id,
        {
          pinned: Boolean(row.pinned),
          unread: Boolean(row.unread),
          awaitingApproval,
          state,
          turnFailure: state === 'failed' ? row.turnError : null,
        },
      ];
    }),
  );
}
