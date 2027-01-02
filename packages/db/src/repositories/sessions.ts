import {
  type Attachment,
  type EffectiveSessionSettings,
  type HarnessKind,
  type TurnChange,
  type TurnChoice,
  type PostMessageAccepted,
  type Session,
  type SessionListItem,
  type SessionProvider,
  SessionRepository,
  sessionState,
  type SessionStatus,
} from '@yoke/contracts';
import { idleDeadline } from '@yoke/domain';
import { type Selectable, sql } from 'kysely';
import type { Database, TurnTrigger } from '../schema.ts';
import { notifyRightsChange } from './rights-changes.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newId, storableText, toJson } from '../values.ts';
import { notifyAccessChanged } from './access-grants.ts';
import { getSessionRepositories, insertSessionRepository, type NewSessionRepository } from './git.ts';
import { listUserRefs } from './members.ts';
import { InvalidCursorError, type Page } from './page.ts';
import { getCurrentMachines, type Machine, toMachineView } from './machines.ts';
import { postMessage } from './messages.ts';
import { getProviderProfileVersion, getProviderRefs, type ProviderProfile } from './provider-profiles.ts';
import { getSessionMarks } from './session-marks.ts';

type Row = Omit<Selectable<Database['sessions']>, 'status'> & { status: SessionStatus };
/** The others are being deleted, or are: nobody sees them any more. */
const VISIBLE: readonly SessionStatus[] = ['open', 'archived'];

const toSession = (
  row: Row,
  machine: Machine | undefined,
  provider: SessionProvider | undefined,
  repositories: readonly SessionRepository[],
): Session => ({
  id: row.id,
  projectId: row.project_id,
  ownerUserId: row.owner_user_id,
  title: row.title,
  harness: row.harness,
  harnessAccountId: row.harness_account_id,
  harnessAccountPoolId: row.harness_account_pool_id,
  ...(provider && { provider }),
  model: row.model,
  reasoningEffort: row.reasoning_effort,
  permissionMode: row.permission_mode,
  status: row.status,
  repository: repositories[0] ? SessionRepository.parse(repositories[0]) : null,
  repositories: repositories.map((one) => SessionRepository.parse(one)),
  machine: machine ? toMachineView(machine) : null,
  effective: {
    idleTimeoutSeconds: row.idle_timeout_seconds,
    maxLifetimeSeconds: row.max_lifetime_seconds,
    sources: row.settings_sources,
    // Sessions from before settings were stored have none.
    ...(Object.keys(row.settings).length > 0 && { settings: row.settings }),
  },
  lastActivityAt: row.last_activity_at.toISOString(),
  createdAt: row.created_at.toISOString(),
});

/** The sessions with what their views take from other tables. */
async function toSessions(trx: Trx, tenant: TenantScope, rows: Row[]): Promise<Session[]> {
  const machines = await getCurrentMachines(
    trx,
    tenant,
    rows.map(({ id }) => id),
  );
  const providers = await getProviderRefs(
    trx,
    tenant,
    rows.map((row) => row.provider_profile_id),
  );
  const repositories = await getSessionRepositories(
    trx,
    tenant,
    rows.map(({ id }) => id),
  );
  return rows.map((row) =>
    toSession(
      row,
      machines.get(row.id),
      providers.get(row.provider_profile_id),
      repositories.get(row.id) ?? [],
    ),
  );
}

export interface NewSession {
  projectId: string;
  providerProfileId: string;
  /** Its machines are launched with this version, until it moves to another profile. */
  providerProfileVersionId: string;
  harness: HarnessKind;
  /** The login its turns use. */
  harnessAccountId?: string | null;
  /** The pool that gave it. */
  harnessAccountPoolId?: string | null;
  title: string;
  /** Side by side, and the agent starts in the first. Left out: it works in an empty directory. */
  repositories?: readonly NewSessionRepository[];
  /** What the session itself chooses. Left out: nothing. */
  choice?: TurnChoice;
  /** What its first turn is started with, with everything considered. */
  firstTurn?: TurnChoice;
  /** Resolved now and kept for the life of the session. */
  effective: EffectiveSessionSettings;
  firstMessage?: string;
  /** Images of the first message, from `imagesToSend`. With them it may have no text. */
  attachments?: readonly Attachment[];
  trigger?: TurnTrigger;
  /** The request that starts it, for the logs of its first turn. */
  requestId?: string | undefined;
  now: Date;
}

/** Creates a session owned by the acting user, with its first message, turn and job when given. */
export async function createSession(
  trx: Trx,
  ctx: TenantContext,
  input: NewSession,
): Promise<{ session: Session; first: PostMessageAccepted | null }> {
  const row = await trx
    .insertInto('sessions')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      project_id: input.projectId,
      owner_user_id: ctx.userId,
      provider_profile_id: input.providerProfileId,
      provider_profile_version_id: input.providerProfileVersionId,
      harness: input.harness,
      harness_account_id: input.harnessAccountId ?? null,
      harness_account_pool_id: input.harnessAccountPoolId ?? null,
      title: storableText(input.title),
      model: input.choice?.model ?? null,
      reasoning_effort: input.choice?.reasoningEffort ?? null,
      permission_mode: input.choice?.permissionMode ?? null,
      status: 'open',
      idle_timeout_seconds: input.effective.idleTimeoutSeconds,
      max_lifetime_seconds: input.effective.maxLifetimeSeconds,
      settings_sources: toJson(input.effective.sources),
      settings: toJson(input.effective.settings ?? {}),
      last_activity_at: input.now,
    })
    .returningAll()
    .$narrowType<{ status: 'open' }>()
    .executeTakeFirstOrThrow();
  const { repositories = [], now } = input;
  for (const [position, repository] of repositories.entries()) {
    await insertSessionRepository(trx, ctx, { session: row, repository, position, now });
  }
  const [session] = await toSessions(trx, ctx, [row]);
  if (!session) throw new Error('the created session is missing');
  const { firstMessage, attachments = [] } = input;
  if (firstMessage === undefined && attachments.length === 0) return { session, first: null };
  const { message, turnId } = await postMessage(trx, ctx, {
    sessionId: row.id,
    body: firstMessage ?? '',
    attachments,
    now: input.now,
    ...(input.trigger && { trigger: input.trigger }),
    requestId: input.requestId,
    ...(input.firstTurn && { uses: input.firstTurn }),
  });
  return { session, first: { messageId: message.id, turnId } };
}

/** Any session of the organization, except one that is deleted. Check `canAccessSession` before showing it to a user. */
export async function getSession(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<Session | undefined> {
  const rows = await trx
    .selectFrom('sessions')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .where('status', 'in', VISIBLE)
    .$narrowType<{ status: SessionStatus }>()
    .execute();
  return (await toSessions(trx, tenant, rows))[0];
}

/**
 * `getSession`, holding the session's row lock until the transaction ends. Take it before changing
 * the session's machine or turns: messages and events lock the session first too, so a transaction
 * that starts with the machine can deadlock with them.
 */
export async function lockSession(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<Session | undefined> {
  await trx
    .selectFrom('sessions')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .forNoKeyUpdate()
    .execute();
  return getSession(trx, tenant, sessionId);
}

/** The provider profile new machines of this session use, at its version. Also one that was removed. */
export async function getSessionProviderProfile(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<ProviderProfile | undefined> {
  const row = await trx
    .selectFrom('sessions as s')
    .innerJoin('provider_profiles as p', 'p.id', 's.provider_profile_id')
    .innerJoin('provider_profile_versions as v', (join) =>
      join.onRef('v.profile_id', '=', 'p.id').onRef('v.version', '=', 'p.current_version'),
    )
    // Null in sessions of a release that did not know versions: the current one.
    .select((eb) => eb.fn.coalesce('s.provider_profile_version_id', 'v.id').as('versionId'))
    .where('s.organization_id', '=', tenant.organizationId)
    .where('s.id', '=', sessionId)
    .executeTakeFirst();
  return row && getProviderProfileVersion(trx, tenant, row.versionId);
}

export interface SessionQuery {
  /** `all` needs the `session.read_all` permission, which the caller checks. */
  owner: 'me' | 'all';
  projectId?: string;
  /** The only project the caller may see, besides what they asked for. */
  onlyProjectId?: string;
  status?: SessionStatus;
  /** Part of the title. */
  search?: string;
  /** By what the acting user pinned. */
  pinned?: 'only' | 'without';
  cursor?: string;
  limit: number;
}

/** Most recently active first. */
export async function listSessions(
  trx: Trx,
  ctx: TenantContext,
  query: SessionQuery,
): Promise<Page<SessionListItem>> {
  let select = trx
    .selectFrom('sessions')
    .selectAll()
    .where('organization_id', '=', ctx.organizationId)
    .where('status', 'in', query.status === undefined ? VISIBLE : [query.status])
    .$narrowType<{ status: SessionStatus }>();
  if (query.owner === 'me') select = select.where('owner_user_id', '=', ctx.userId);
  if (query.projectId !== undefined) select = select.where('project_id', '=', query.projectId);
  if (query.onlyProjectId !== undefined) select = select.where('project_id', '=', query.onlyProjectId);
  if (query.search !== undefined) {
    const pattern = `%${query.search.replace(/[\\%_]/g, '\\$&')}%`;
    select = select.where('title', 'ilike', pattern);
  }
  if (query.pinned !== undefined) {
    const { pinned } = query;
    select = select.where((eb) => {
      const isPinned = eb.exists(
        eb
          .selectFrom('session_pins as pin')
          .select('pin.session_id')
          .where('pin.organization_id', '=', ctx.organizationId)
          .where('pin.user_id', '=', ctx.userId)
          .whereRef('pin.session_id', '=', 'sessions.id'),
      );
      return pinned === 'only' ? isPinned : eb.not(isPinned);
    });
  }
  if (query.cursor !== undefined) {
    const { at, id } = parseCursor(query.cursor);
    select = select.where((eb) => eb(eb.refTuple('last_activity_at', 'id'), '<', eb.tuple(at, id)));
  }
  const rows = await select
    .orderBy('last_activity_at', 'desc')
    .orderBy('id', 'desc')
    .limit(query.limit + 1)
    .execute();
  const items = rows.slice(0, query.limit);
  const last = items.at(-1);
  const sessions = await toSessions(trx, ctx, items);
  const owners = await listUserRefs(
    trx,
    ctx,
    sessions.map(({ ownerUserId }) => ownerUserId),
  );
  const marks = await getSessionMarks(
    trx,
    ctx,
    sessions.map(({ id }) => id),
  );
  return {
    items: sessions.map((session) => ({
      ...session,
      owner: owners.get(session.ownerUserId) ?? null,
      ...(marks.get(session.id) ?? {
        ...{ pinned: false, unread: false, awaitingApproval: false },
        state: sessionState(session.status, null, false),
        turnFailure: null,
      }),
    })),
    nextCursor:
      last && rows.length > items.length ? `${last.last_activity_at.toISOString()}_${last.id}` : null,
  };
}

const CURSOR =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

function parseCursor(cursor: string): { at: Date; id: string } {
  const [, time = '', id = ''] = CURSOR.exec(cursor) ?? [];
  const at = new Date(time);
  if (Number.isNaN(at.getTime())) throw new InvalidCursorError();
  return { at, id };
}

/** The user's sessions that are open or still have a machine. */
export async function listActiveSessionIds(trx: Trx, tenant: TenantScope, userId: string): Promise<string[]> {
  const rows = await trx
    .selectFrom('sessions as s')
    .select('s.id')
    .where('s.organization_id', '=', tenant.organizationId)
    .where('s.owner_user_id', '=', userId)
    .where((eb) =>
      eb.or([
        eb('s.status', '=', 'open'),
        eb.exists(
          eb
            .selectFrom('session_vms as vm')
            .select('vm.id')
            .whereRef('vm.session_id', '=', 's.id')
            .where('vm.status', 'not in', ['destroyed', 'failed']),
        ),
      ]),
    )
    .orderBy('s.id')
    .execute();
  return rows.map(({ id }) => id);
}

export async function updateSession(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
  patch: { title?: string | undefined; status?: SessionStatus | undefined } & TurnChange,
): Promise<Session | undefined> {
  if (Object.values(patch).every((value) => value === undefined)) return getSession(trx, tenant, sessionId);
  const rows = await trx
    .updateTable('sessions')
    .set({
      title: patch.title === undefined ? undefined : storableText(patch.title),
      status: patch.status,
      model: patch.model,
      reasoning_effort: patch.reasoningEffort,
      permission_mode: patch.permissionMode,
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .where('status', 'in', VISIBLE)
    .returningAll()
    .$narrowType<{ status: SessionStatus }>()
    .execute();
  if (patch.status !== undefined) await notifyAccessChanged(trx, sessionId);
  return (await toSessions(trx, tenant, rows))[0];
}

/** What the web address of everything in the organization begins with. */
export async function getOrganizationSlug(trx: Trx, { organizationId }: TenantScope): Promise<string> {
  const query = trx.selectFrom('organizations').select('slug').where('id', '=', organizationId);
  return (await query.executeTakeFirstOrThrow()).slug;
}

/** Whether the session gets the token of its owner's GitHub connection, as far as it has a say. */
export async function wantsGithubToken(trx: Trx, tenant: TenantScope, sessionId: string): Promise<boolean> {
  const row = await trx
    .selectFrom('sessions')
    .select('github_token')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .executeTakeFirst();
  return row?.github_token ?? false;
}
export async function setGithubTokenWanted(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
  wanted: boolean,
): Promise<void> {
  await notifyRightsChange(trx, tenant);
  await trx
    .updateTable('sessions')
    .set({ github_token: wanted })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .execute();
}

/** Lets the next machines of a session come from another provider profile. */
export async function setSessionProfile(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
  profile: Pick<ProviderProfile, 'id' | 'versionId'>,
): Promise<Session | undefined> {
  const rows = await trx
    .updateTable('sessions')
    .set({ provider_profile_id: profile.id, provider_profile_version_id: profile.versionId })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .where('status', 'in', VISIBLE)
    .returningAll()
    .$narrowType<{ status: SessionStatus }>()
    .execute();
  return (await toSessions(trx, tenant, rows))[0];
}

/** The last message that the agent does not know any more, because a person cleared the conversation. 0: none. */
export async function getClearedThrough(trx: Trx, tenant: TenantScope, sessionId: string): Promise<number> {
  const row = await trx
    .selectFrom('sessions')
    .select('cleared_through_seq as seq')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .executeTakeFirst();
  return row?.seq ?? 0;
}

/**
 * Lets the agent forget every message until now: its harness starts a new conversation with the next turn,
 * and no later machine is told of them. Returns the `seq` of the last of them, or null when nothing was said
 * since the last time. Hold the session's lock.
 */
export async function clearConversation(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<number | null> {
  const { latest } = await trx
    .selectFrom('messages')
    .select((eb) => eb.fn.max('seq').as('latest'))
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .executeTakeFirstOrThrow();
  // Null without messages, although the type says number.
  const seq = (latest as number | null) ?? 0;
  if (seq <= (await getClearedThrough(trx, tenant, sessionId))) return null;
  await trx
    .updateTable('sessions')
    .set({ cleared_through_seq: seq })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .execute();
  await trx
    .updateTable('session_vms')
    .set({ harness_session_ref: null })
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('status', 'not in', ['destroyed', 'failed'])
    .execute();
  return seq;
}

/**
 * Records activity that `countsAsActivity`: moves the session's last activity and, with it, the idle
 * deadline of its live machine. Never moves either backwards.
 */
export async function touchSession(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
  at: Date,
): Promise<void> {
  const session = await trx
    .updateTable('sessions')
    .set({ last_activity_at: sql<Date>`greatest(last_activity_at, ${at})` })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', sessionId)
    .returning(['last_activity_at', 'idle_timeout_seconds'])
    .executeTakeFirstOrThrow();
  const deadline = idleDeadline({
    lastActivityAt: session.last_activity_at,
    idleTimeoutSeconds: session.idle_timeout_seconds,
  });
  await trx
    .updateTable('session_vms')
    .set({ idle_deadline_at: sql<Date>`greatest(idle_deadline_at, ${deadline})` })
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('status', 'not in', ['destroyed', 'failed'])
    .execute();
}
