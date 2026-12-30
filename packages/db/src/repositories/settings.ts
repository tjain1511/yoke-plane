import type {
  SettingCap,
  SettingEntry,
  SettingKey,
  SettingScope,
  SettingsHistoryEntry,
} from '@yoke/contracts';
import { SettingKey as Key } from '@yoke/contracts';
import { type SettingLayer, SETTINGS } from '@yoke/domain';
import { type Selectable, sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database } from '../schema.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newId, toJson } from '../values.ts';
import { listUserRefs } from './members.ts';
import { InvalidCursorError, type Page } from './page.ts';
import { notifyRightsChange } from './rights-changes.ts';

type ValueRow = Selectable<Database['settings_values']>;
type ChangeRow = Selectable<Database['settings_changes']>;

/** One scope of an organization. */
export interface ScopeRef {
  scope: 'organization' | 'project' | 'user';
  scopeId: string;
}

const toEntry = (row: ValueRow): SettingEntry => ({
  ...(row.has_value && { value: row.value }),
  locked: row.locked,
  ...(row.cap !== null && { cap: row.cap as SettingCap }),
});

/** Rows of settings that no longer exist are left out. */
const toLayer = (scope: SettingScope, rows: readonly ValueRow[]): SettingLayer => ({
  scope,
  entries: Object.fromEntries(
    rows.filter(({ key }) => Key.safeParse(key).success).map((row) => [row.key, toEntry(row)]),
  ),
});

/** What the platform's administrators set. Readable in every organization. */
export async function getPlatformSettings(db: Db | Trx): Promise<SettingLayer> {
  const { rows } = await sql<ValueRow>`select * from platform_settings()`.execute(db);
  return toLayer('platform', rows);
}

/** What each scope that applies says, from the platform down. */
export async function listSettingLayers(
  trx: Trx,
  tenant: TenantScope,
  { projectId, userId }: { projectId?: string | undefined; userId?: string | undefined } = {},
): Promise<SettingLayer[]> {
  const scopes: [ScopeRef['scope'], string | undefined][] = [
    ['organization', tenant.organizationId],
    ['project', projectId],
    ['user', userId],
  ];
  const ids = scopes.flatMap(([, id]) => id ?? []);
  const rows = await trx
    .selectFrom('settings_values')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('scope_id', 'in', ids)
    .execute();
  const layers = scopes.flatMap(([scope, id]) =>
    id === undefined
      ? []
      : [
          toLayer(
            scope,
            rows.filter((row) => row.scope === scope && row.scope_id === id),
          ),
        ],
  );
  return [await getPlatformSettings(trx), ...layers];
}

/** What every project says about one setting. Those that say nothing are missing. */
export async function listProjectEntries(
  trx: Trx,
  tenant: TenantScope,
  key: SettingKey,
): Promise<Map<string, SettingLayer>> {
  const rows = await trx
    .selectFrom('settings_values')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('scope', '=', 'project')
    .where('key', '=', key)
    .execute();
  return new Map(
    rows.flatMap((row) =>
      row.scope_id === null ? [] : [[row.scope_id, toLayer('project', [row])] as const],
    ),
  );
}

/**
 * Makes changes of settings wait for each other until the transaction ends, so that each is checked
 * against the locks and caps of the one before.
 */
export async function lockSettings(trx: Trx): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended('yoke.settings', 0))`.execute(trx);
}

export interface EntryChange {
  key: SettingKey;
  before: SettingEntry | null;
  after: SettingEntry | null;
}
interface ChangeSet {
  changes: readonly EntryChange[];
  rollbackTo?: string | undefined;
  now: Date;
}

/** Writes checked changes and their history. Call `lockSettings` before reading what they build on. */
export async function writeSettings(
  trx: Trx,
  ctx: TenantContext,
  { scope, scopeId, changes, rollbackTo, now }: ScopeRef & ChangeSet,
): Promise<string> {
  const changeSetId = newId();
  const place = { organization_id: ctx.organizationId, scope, scope_id: scopeId } as const;
  for (const { key, before, after } of changes) {
    await trx
      .insertInto('settings_changes')
      .values({
        ...place,
        id: newId(),
        change_set_id: changeSetId,
        actor_user_id: ctx.userId,
        via: 'api',
        key,
        before: before && toJson(before),
        after: after && toJson(after),
        rollback_to: rollbackTo ?? null,
        created_at: now,
      })
      .execute();
    if (after === null) {
      await trx
        .deleteFrom('settings_values')
        .where('organization_id', '=', ctx.organizationId)
        .where('scope', '=', scope)
        .where('scope_id', '=', scopeId)
        .where('key', '=', key)
        .execute();
      continue;
    }
    const value = {
      value: after.value === undefined ? null : toJson(after.value),
      has_value: after.value !== undefined,
      schema_version: SETTINGS[key].schemaVersion,
      locked: after.locked,
      cap: after.cap === undefined ? null : toJson(after.cap),
      updated_at: now,
    };
    await trx
      .insertInto('settings_values')
      .values({ ...place, id: newId(), key, ...value })
      .onConflict((conflict) =>
        conflict.columns(['organization_id', 'scope', 'scope_id', 'key']).doUpdateSet(value),
      )
      .execute();
  }
  await notifyRightsChange(trx, ctx);
  return changeSetId;
}

/** `writeSettings` for the platform. Check that the user is a platform administrator first. */
export async function writePlatformSettings(
  trx: Trx,
  { actorUserId, changes, rollbackTo, now }: ChangeSet & { actorUserId: string },
): Promise<string> {
  const changeSetId = newId();
  for (const { key, before, after } of changes) {
    await sql`select write_platform_setting(
      ${newId()}, ${changeSetId}, ${actorUserId}, 'api', ${rollbackTo ?? null}, ${key},
      ${SETTINGS[key].schemaVersion}, ${before && toJson(before)}::jsonb, ${after && toJson(after)}::jsonb, ${now}
    )`.execute(trx);
  }
  await notifyRightsChange(trx, null);
  return changeSetId;
}

/** Rows of one change set become one entry. Expects them in order. */
function toHistory(rows: readonly ChangeRow[]): Omit<SettingsHistoryEntry, 'actor'>[] {
  const sets = new Map<string, Omit<SettingsHistoryEntry, 'actor'>>();
  for (const row of rows) {
    let entry = sets.get(row.change_set_id);
    if (!entry) {
      entry = {
        id: row.change_set_id,
        at: row.created_at.toISOString(),
        actorUserId: row.actor_user_id ?? '',
        scope: row.scope,
        scopeId: row.scope_id,
        rollbackTo: row.rollback_to,
        changes: [],
      };
      sets.set(row.change_set_id, entry);
    }
    const key = Key.safeParse(row.key);
    if (key.success) entry.changes.push({ key: key.data, before: row.before, after: row.after });
  }
  return [...sets.values()];
}

/** The rows of both kinds of history: the tenant's own, or the platform's through its function. */
const changesOf = (trx: Db | Trx, tenant: TenantScope | null) =>
  tenant
    ? trx.selectFrom('settings_changes').selectAll().where('organization_id', '=', tenant.organizationId)
    : trx.selectFrom(sql<ChangeRow>`platform_settings_changes()`.as('settings_changes')).selectAll();

/** Change sets, newest first. The cursor is the number of the last one's first row. */
export async function listSettingsHistory(
  trx: Trx,
  tenant: TenantScope | null,
  query: {
    place?: ScopeRef | undefined;
    /** Leaves out the changes that other users made for themselves. */
    visibleTo?: string | undefined;
    cursor?: string | undefined;
    limit: number;
  },
): Promise<Page<SettingsHistoryEntry>> {
  if (query.cursor !== undefined && !/^\d{1,15}$/.test(query.cursor)) throw new InvalidCursorError();
  const { place, visibleTo, cursor } = query;
  let sets = trx
    .selectFrom(changesOf(trx, tenant).as('changes'))
    .select((eb) => ['change_set_id', eb.fn.min('seq').as('first')])
    .groupBy('change_set_id');
  if (place) sets = sets.where('scope', '=', place.scope).where('scope_id', '=', place.scopeId);
  if (visibleTo !== undefined) {
    sets = sets.where((eb) => eb.or([eb('scope', '<>', 'user'), eb('scope_id', '=', visibleTo)]));
  }
  if (cursor !== undefined) sets = sets.having((eb) => eb.fn.min('seq'), '<', Number(cursor));
  const page = await sets
    .orderBy('first', 'desc')
    .limit(query.limit + 1)
    .execute();
  const shown = page.slice(0, query.limit);
  if (shown.length === 0) return { items: [], nextCursor: null };
  const rows = await changesOf(trx, tenant)
    .where(
      'change_set_id',
      'in',
      shown.map((set) => set.change_set_id),
    )
    .orderBy('seq')
    .execute();
  const entries = new Map(toHistory(rows).map((entry) => [entry.id, entry]));
  const actors = tenant
    ? await listUserRefs(
        trx,
        tenant,
        [...entries.values()].map(({ actorUserId }) => actorUserId),
      )
    : undefined;
  return {
    items: shown.flatMap(({ change_set_id }) => {
      const entry = entries.get(change_set_id);
      return entry ? [{ ...entry, actor: actors?.get(entry.actorUserId) ?? null }] : [];
    }),
    nextCursor: page.length > shown.length ? String(shown.at(-1)?.first) : null,
  };
}

/**
 * A change set, and what its scope said about every setting right before and right after it, where that
 * differs from now.
 */
export async function getSettingsAt(
  trx: Trx,
  tenant: TenantScope | null,
  changeSetId: string,
  to: 'before' | 'after',
): Promise<
  | {
      scope: SettingScope;
      scopeId: string | null;
      entries: { key: SettingKey; entry: SettingEntry | null }[];
    }
  | undefined
> {
  const [first] = await changesOf(trx, tenant)
    .where('change_set_id', '=', changeSetId)
    .orderBy('seq')
    .limit(1)
    .execute();
  if (!first) return undefined;
  // The oldest change after that moment knows what was there.
  const later = await changesOf(trx, tenant)
    .where('scope', '=', first.scope)
    .where('scope_id', 'is not distinct from', first.scope_id)
    .where('seq', '>=', first.seq)
    .orderBy('seq')
    .execute();
  const entries = new Map<SettingKey, SettingEntry | null>();
  for (const row of later) {
    if (to === 'after' && row.change_set_id === changeSetId) continue;
    const key = Key.safeParse(row.key);
    if (key.success && !entries.has(key.data)) entries.set(key.data, row.before);
  }
  return {
    scope: first.scope,
    scopeId: first.scope_id,
    entries: [...entries].map(([key, entry]) => ({ key, entry })),
  };
}

/** A value that some scope or session below holds. */
export interface HeldValue {
  key: SettingKey;
  value: unknown;
}
export interface HeldBelow {
  organizations: HeldValue[];
  projects: HeldValue[];
  users: HeldValue[];
  /** One for each open session, or a number of them with the same value. */
  sessions: (HeldValue & { count: number })[];
}

/** The values set below a scope, and those that its open sessions were created with. */
export async function listHeldBelow(
  trx: Trx,
  tenant: TenantScope | null,
  place: ScopeRef | null,
  keys: readonly SettingKey[],
): Promise<HeldBelow> {
  const names = [...keys];
  if (!tenant || !place) {
    const { rows } = await sql<
      Pick<ValueRow, 'scope' | 'value'> & { key: SettingKey }
    >`select * from settings_below_platform(${names}::text[])`.execute(trx);
    const { rows: sessions } = await sql<
      HeldValue & { sessions: number }
    >`select * from open_session_settings(${names}::text[])`.execute(trx);
    const at = (scope: SettingScope) => rows.filter((row) => row.scope === scope);
    return {
      organizations: at('organization'),
      projects: at('project'),
      users: at('user'),
      sessions: sessions.map(({ key, value, sessions: count }) => ({ key, value, count })),
    };
  }
  const rows =
    place.scope === 'user'
      ? []
      : await trx
          .selectFrom('settings_values')
          .select(['scope', 'key', 'value'])
          .where('organization_id', '=', tenant.organizationId)
          .where('scope', 'in', place.scope === 'organization' ? ['project', 'user'] : ['user'])
          .where('has_value', '=', true)
          .where('key', 'in', names)
          .execute();
  let open = trx
    .selectFrom('sessions')
    .select('settings')
    .where('organization_id', '=', tenant.organizationId)
    .where('status', '=', 'open');
  if (place.scope === 'project') open = open.where('project_id', '=', place.scopeId);
  if (place.scope === 'user') open = open.where('owner_user_id', '=', place.scopeId);
  const sessions = await open.execute();
  const at = (scope: SettingScope) =>
    rows
      .filter((row) => row.scope === scope)
      .map(({ key, value }): HeldValue => ({ key: key as SettingKey, value }));
  return {
    organizations: [],
    projects: at('project'),
    users: at('user'),
    sessions: sessions.flatMap(({ settings }) =>
      keys.flatMap((key) => {
        const held = settings[key];
        return held ? [{ key, value: held.value, count: 1 }] : [];
      }),
    ),
  };
}
