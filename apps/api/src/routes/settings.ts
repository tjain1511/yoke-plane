import {
  type Session,
  EditableSettingScope,
  HarnessKind,
  PageQuery,
  RollbackSettings,
  type SettingChange,
  type SettingEntry,
  SettingKey,
  type SettingRejection,
  type SettingScope,
  type SettingsHistoryEntry,
  SettingsHistoryQuery,
  type SettingsPreview,
  SettingsQuery,
  type SettingsView,
  type SettingView,
  UpdatePlatformSettings,
  UpdateSettings,
} from '@yoke/contracts';
import {
  type Db,
  type EntryChange,
  getPlatformSettings,
  getProject,
  getSettingsAt,
  listHeldBelow,
  listProviderProfiles,
  listSettingsHistory,
  lockSettings,
  type Page,
  type ScopeRef,
  type Trx,
  writePlatformSettings,
  writeSettings,
} from '@yoke/db';
import {
  allows,
  describeSetting,
  isOverridden,
  layersAbove,
  resolveSettings,
  type SettingLayer,
  SETTINGS,
  validateChange,
} from '@yoke/domain';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { appendUserAction } from '../audit.ts';
import { signedIn } from '../auth/authenticate.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { readableSession, requirePermission, type TenantCall, type TenantRoutes } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import {
  offeredOnly,
  offersHarness,
  rejected,
  settingLayers,
  type SettingsConfig,
  withEnvironment,
} from '../settings.ts';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The settings as one scope sees them. `layers` may hold more specific scopes, which are left out. */
function viewSettings(
  layers: readonly SettingLayer[],
  scope: SettingScope,
  scopeId: string | null,
  mayEdit: boolean,
): SettingsView {
  const above = layersAbove(layers, scope);
  const own = layers.find((layer) => layer.scope === scope);
  const inherited = resolveSettings(above);
  const effective = resolveSettings(own ? [...above, own] : above);
  const settings = SettingKey.options.map((key): SettingView => ({
    ...describeSetting(key),
    effective: effective[key],
    inherited: inherited[key],
    own: own?.entries[key] ?? null,
    editable: mayEdit && SETTINGS[key].scopes.includes(scope) && !inherited[key].lockedBy,
  }));
  return { scope, scopeId, settings };
}

/** The settings that make sense here: none about a harness that this installation does not have. */
const offeredSettings = (config: SettingsConfig, view: SettingsView): SettingsView => ({
  ...view,
  settings: view.settings
    .filter(({ harness }) => harness === null || offersHarness(config, harness))
    .map((setting) =>
      setting.key === 'harness.enabled' && setting.options
        ? { ...setting, options: setting.options.filter((kind) => offersKind(config, kind)) }
        : setting,
    ),
});
const offersKind = (config: SettingsConfig, kind: unknown) => {
  const harness = HarnessKind.safeParse(kind);
  return !harness.success || offersHarness(config, harness.data);
};

/** What a change says about a harness that this installation does not have. */
function notOffered(config: SettingsConfig, { key, value }: SettingChange): SettingRejection | null {
  const about = key === 'harness.enabled' && Array.isArray(value) ? value : [SETTINGS[key].harness];
  if (value === undefined || about.every((kind) => offersKind(config, kind))) return null;
  return {
    key,
    reason: 'invalid_value',
    message: `${key}: names a harness that this installation does not have`,
  };
}

interface Evaluation {
  accepted: EntryChange[];
  rejections: SettingRejection[];
  /** With the accepted changes in place. */
  after: SettingLayer[];
}

/** Checks every change against what applies now. Changes nothing. */
function evaluate(
  config: SettingsConfig,
  layers: readonly SettingLayer[],
  scope: SettingScope,
  changes: readonly SettingChange[],
): Evaluation {
  const own = layers.find((layer) => layer.scope === scope);
  const entries = new Map(Object.entries(own?.entries ?? {}) as [SettingKey, SettingEntry][]);
  const accepted: EntryChange[] = [];
  const rejections: SettingRejection[] = [];
  for (const change of changes) {
    const { key } = change;
    const unknown = notOffered(config, change);
    if (unknown) {
      rejections.push(unknown);
      continue;
    }
    const checked = validateChange(SETTINGS, layers, { ...change, scope });
    if (!checked.ok) {
      rejections.push(checked.error);
      continue;
    }
    const before = entries.get(key) ?? null;
    if (same(before, checked.value)) continue;
    accepted.push({ key, before, after: checked.value });
    if (checked.value) entries.set(key, checked.value);
    else entries.delete(key);
  }
  const after = [
    ...layers.filter((layer) => layer !== own),
    { scope, entries: Object.fromEntries(entries) as SettingLayer['entries'] },
  ];
  return { accepted, rejections, after };
}

async function previewOf(
  trx: Trx,
  tenant: TenantCall['ctx'] | null,
  place: ScopeRef | null,
  layers: readonly SettingLayer[],
  { accepted, rejections, after }: Evaluation,
): Promise<SettingsPreview> {
  const keys = accepted.map(({ key }) => key);
  const scope = place?.scope ?? 'platform';
  const upTo = (all: readonly SettingLayer[]) => [
    ...layersAbove(all, scope),
    ...all.filter((layer) => layer.scope === scope),
  ];
  const before = resolveSettings(upTo(layers));
  const then = resolveSettings(upTo(after));
  const held =
    keys.length === 0
      ? { organizations: [], projects: [], users: [], sessions: [] }
      : await listHeldBelow(trx, tenant, place, keys);
  const affected = keys.map((key) => {
    const count = (values: readonly { key: SettingKey; value: unknown; count?: number }[]) =>
      values
        .filter((value) => value.key === key && isOverridden(key, value.value, then[key]))
        .reduce((sum, value) => sum + (value.count ?? 1), 0);
    return {
      key,
      organizations: count(held.organizations),
      projects: count(held.projects),
      users: count(held.users),
      openSessions: count(held.sessions),
    };
  });
  return {
    valid: rejections.length === 0,
    rejections,
    changes: keys
      .filter((key) => !same(before[key], then[key]))
      .map((key) => ({ key, before: before[key], after: then[key] })),
    affected,
  };
}

/** The changes that put a scope back to `entries`. */
const restore = (entries: readonly { key: SettingKey; entry: SettingEntry | null }[]): SettingChange[] =>
  entries.map(({ key, entry }) => ({
    key,
    ...(entry?.value === undefined ? { clear: true as const } : { value: entry.value }),
    locked: entry?.locked ?? false,
    cap: entry?.cap ?? null,
  }));

const NOTHING_TO_RESTORE = 'the settings already are as they were then';

type Deps = Pick<ApiDependencies, 'config'>;

/** Settings of an organization, its projects and the caller. All changes go through `evaluate`. */
export function registerSettingsRoutes(app: FastifyInstance, tenant: TenantRoutes, { config }: Deps): void {
  app.get(
    '/settings',
    tenant(async (call) => {
      requirePermission(call, 'settings.read');
      const { trx, ctx } = call;
      const query = parse(SettingsQuery, call.request.query);
      if (query.sessionId !== undefined) return sessionView(call, config, query.sessionId);
      if (query.projectId !== undefined) await requireProject(call, query.projectId);
      const userId = query.userId && ctx.userId;
      const layers = await settingLayers(trx, ctx, config, { projectId: query.projectId, userId });
      if (userId !== undefined)
        return offeredSettings(
          config,
          viewSettings(layers, 'user', userId, allows(ctx, 'settings.write_own')),
        );
      const mayEdit = allows(ctx, 'settings.manage');
      const view =
        query.projectId === undefined
          ? viewSettings(layers, 'organization', ctx.organizationId, mayEdit)
          : viewSettings(layers, 'project', query.projectId, mayEdit);
      return offeredSettings(config, view);
    }),
  );

  app.post(
    '/settings/preview',
    tenant(async (call) => {
      const { trx, ctx } = call;
      const { changes, ...where } = parse(UpdateSettings, call.request.body);
      const place = await editablePlace(call, where);
      await lockSettings(call.trx);
      await requireKnownProfiles(call, changes, await storedRates(call, config, place));
      const layers = await layersFor(call, config, place);
      return previewOf(trx, ctx, place, layers, evaluate(config, layers, place.scope, changes));
    }),
  );

  app.put(
    '/settings',
    tenant(async (call) => {
      const { changes, ...where } = parse(UpdateSettings, call.request.body);
      const place = await editablePlace(call, where);
      await lockSettings(call.trx);
      await requireKnownProfiles(call, changes, await storedRates(call, config, place));
      await apply(call, config, place, changes);
      return viewPlace(call, config, place);
    }),
  );

  app.get(
    '/settings/history',
    tenant(async (call): Promise<Page<SettingsHistoryEntry>> => {
      requirePermission(call, 'settings.read');
      const { trx, ctx } = call;
      const { scope, scopeId, cursor, limit } = parse(SettingsHistoryQuery, call.request.query);
      const visibleTo = allows(ctx, 'settings.manage') ? undefined : ctx.userId;
      const ids = { organization: ctx.organizationId, project: scopeId, user: scopeId ?? ctx.userId };
      const id = scope && ids[scope];
      if (scope && id === undefined) throw new ApiError('validation_failed', 'a project needs a scopeId');
      const place = scope && id !== undefined ? { scope, scopeId: id } : undefined;
      return listSettingsHistory(trx, ctx, { place, visibleTo, cursor, limit });
    }),
  );

  app.post(
    '/settings/rollback/preview',
    tenant(async (call) => {
      await lockSettings(call.trx);
      const { place, changes } = await readRollback(call);
      await requireKnownProfiles(call, changes, 'any');
      const layers = await layersFor(call, config, place);
      return previewOf(call.trx, call.ctx, place, layers, evaluate(config, layers, place.scope, changes));
    }),
  );

  app.post(
    '/settings/rollback',
    tenant(async (call) => {
      await lockSettings(call.trx);
      const { place, changes, entryId } = await readRollback(call);
      await requireKnownProfiles(call, changes, 'any');
      const changed = await apply(call, config, place, changes, entryId);
      if (!changed) throw new ApiError('conflict', NOTHING_TO_RESTORE);
      return viewPlace(call, config, place);
    }),
  );
}

/** What a rollback changes and where, if the caller may do that. */
async function readRollback(
  call: TenantCall,
): Promise<{ place: ScopeRef; changes: SettingChange[]; entryId: string }> {
  requirePermission(call, 'settings.write_own');
  const { entryId, to } = parse(RollbackSettings, call.request.body);
  const then = await getSettingsAt(call.trx, call.ctx, entryId, to);
  const scope = EditableSettingScope.safeParse(then?.scope);
  if (!then || !scope.success || then.scopeId === null) throw notFound('settings change');
  const place = await editablePlace(call, { scope: scope.data, scopeId: then.scopeId });
  return { place, changes: restore(then.entries), entryId };
}

const requireProject = async ({ trx, ctx }: TenantCall, projectId: string) => {
  if (!(await getProject(trx, ctx, projectId))) throw notFound('project');
};

/** The scope the caller wants to change, if they may: their own, or with `settings.manage` the others. */
async function editablePlace(
  call: TenantCall,
  { scope, scopeId }: { scope: EditableSettingScope; scopeId?: string | undefined },
): Promise<ScopeRef> {
  const { ctx } = call;
  if (scope === 'user') {
    requirePermission(call, 'settings.write_own');
    if (scopeId !== undefined && scopeId !== ctx.userId) {
      throw new ApiError('forbidden', 'only the user can change their own settings', {
        denial: { permission: 'settings.write_own', targetType: 'user', targetId: scopeId },
      });
    }
    return { scope, scopeId: ctx.userId };
  }
  const id = scope === 'organization' ? ctx.organizationId : (scopeId ?? '');
  requirePermission(call, 'settings.manage', { type: scope, id });
  if (scope === 'project') await requireProject(call, id);
  return { scope, scopeId: id };
}

const RATES = 'usage.hourlyRateMicros';
const idsOf = (rates: unknown): string[] =>
  typeof rates === 'object' && rates !== null ? Object.keys(rates) : [];

/** The profiles whose rates the scope has already. Some may have been deleted. */
async function storedRates(call: TenantCall, config: SettingsConfig, place: ScopeRef): Promise<string[]> {
  const layers = await layersFor(call, config, place);
  return idsOf(layers.find(({ scope }) => scope === place.scope)?.entries[RATES]?.value);
}

/**
 * Refuses ids that name no profile here, which would look like a rule and do nothing. Rates may also be
 * of `ratesOf`, because past costs are calculated from them. Call `lockSettings` first, so that no
 * profile is deleted before the change is written.
 */
async function requireKnownProfiles(
  { trx, ctx }: TenantCall,
  changes: readonly SettingChange[],
  ratesOf: readonly string[] | 'any',
) {
  const named = changes.flatMap(({ key, value }): unknown[] => {
    if (key === 'provider.allowedProfileIds') return Array.isArray(value) ? value : [];
    if (key === 'provider.defaultProfileId') return typeof value === 'string' ? [value] : [];
    if (key !== RATES || ratesOf === 'any') return [];
    return idsOf(value).filter((id) => !ratesOf.includes(id));
  });
  if (named.length === 0) return;
  const known = new Set<unknown>((await listProviderProfiles(trx, ctx)).map(({ id }) => id));
  if (named.some((id) => !known.has(id))) {
    throw new ApiError('validation_failed', 'the settings name a provider profile that does not exist');
  }
}

const layersFor = ({ trx, ctx }: TenantCall, config: SettingsConfig, { scope, scopeId }: ScopeRef) =>
  settingLayers(trx, ctx, config, {
    ...(scope === 'project' && { projectId: scopeId }),
    ...(scope === 'user' && { userId: scopeId }),
  });

const viewPlace = async (call: TenantCall, config: SettingsConfig, place: ScopeRef) =>
  offeredSettings(
    config,
    viewSettings(await layersFor(call, config, place), place.scope, place.scopeId, true),
  );

/** Makes all changes or, by throwing, none. False when they change nothing. */
async function apply(
  call: TenantCall,
  config: SettingsConfig,
  place: ScopeRef,
  changes: readonly SettingChange[],
  rollbackTo?: string,
): Promise<boolean> {
  const { trx, ctx, now } = call;
  await lockSettings(trx);
  const { accepted, rejections } = evaluate(
    config,
    await layersFor(call, config, place),
    place.scope,
    changes,
  );
  const action = rollbackTo === undefined ? 'settings.update' : 'settings.rollback';
  const target = { type: place.scope, id: place.scopeId };
  const [rejection] = rejections;
  if (rejection) throw rejected(rejection, action, target);
  if (accepted.length === 0) return false;
  const entryId = await writeSettings(trx, ctx, { ...place, changes: accepted, rollbackTo, now });
  const detail = { entryId, ...(rollbackTo !== undefined && { rollbackTo }), changes: accepted };
  await appendUserAction(trx, { ...ctx, action, target, detail }, now);
  return true;
}

/** What a session was created with, over what would apply to it now. */
type SettingsOfSession = NonNullable<Session['effective']['settings']>;

/** The choice of a session is not fixed at its creation, but is said by the session all the same. */
function chosen({ harness, model, reasoningEffort, permissionMode }: Session): SettingsOfSession {
  const said = (value: unknown) => ({ value, source: 'session', capped: false }) as const;
  const mode = permissionMode && { 'session.permissionMode': said(permissionMode) };
  return {
    ...mode,
    ...(model && { [`model.${harness}.default`]: said(model) }),
    ...(reasoningEffort && { [`model.${harness}.effort`]: said(reasoningEffort) }),
  };
}

async function sessionView(
  call: TenantCall,
  config: SettingsConfig,
  sessionId: string,
): Promise<SettingsView> {
  const session = await readableSession(call, sessionId);
  const layers = await settingLayers(call.trx, call.ctx, config, {
    projectId: session.projectId,
    userId: session.ownerUserId,
  });
  const all = viewSettings(layers, 'session', session.id, false);
  // An old session of a harness that is no longer offered still says what it was given.
  const view = offersHarness(config, session.harness) ? offeredSettings(config, all) : all;
  const kept: SettingsOfSession = { ...session.effective.settings, ...chosen(session) };
  const settings = view.settings.map((setting) => {
    const effective = kept[setting.key] ?? setting.effective;
    const own = effective.source === 'session' ? { value: effective.value, locked: false } : null;
    return { ...setting, effective, own };
  });
  return { ...view, settings };
}

/** The address decides, on every request, so that taking it off the list counts at once. */
export const isPlatformAdmin = (
  { YOKE_PLATFORM_ADMINS }: Pick<ApiDependencies['config'], 'YOKE_PLATFORM_ADMINS'>,
  email: string,
): boolean => YOKE_PLATFORM_ADMINS.includes(email.toLowerCase());

/** The same for the whole deployment, for the administrators named in `YOKE_PLATFORM_ADMINS`. */
export function registerPlatformSettingsRoutes(
  app: FastifyInstance,
  { db, clock, config }: Pick<ApiDependencies, 'db' | 'clock' | 'config'>,
): void {
  const administrator = (request: FastifyRequest): string => {
    const { user } = signedIn(request);
    if (isPlatformAdmin(config, user.email)) return user.id;
    // The audit log belongs to organizations, and this is none's business.
    request.log.warn({ userId: user.id }, 'refused access to the platform settings');
    throw new ApiError('forbidden', 'only platform administrators can see or change these settings');
  };
  const layersNow = async (from: Db | Trx) => withEnvironment(config, [await getPlatformSettings(from)]);
  const view = async (from: Db | Trx) => {
    // Without the environment's values among what the scope itself says.
    const { entries } = offeredOnly(config, await getPlatformSettings(from));
    const all = offeredSettings(config, viewSettings(await layersNow(from), 'platform', null, true));
    return { ...all, settings: all.settings.map((s) => ({ ...s, own: entries[s.key] ?? null })) };
  };

  const change = (
    actorUserId: string,
    read: (trx: Trx) => Promise<{ changes: SettingChange[]; rollbackTo?: string }>,
  ) =>
    db.transaction().execute(async (trx) => {
      await lockSettings(trx);
      const { changes, rollbackTo } = await read(trx);
      // Against what is stored, so that history does not mix it with the environment.
      const { accepted, rejections } = evaluate(
        config,
        [await getPlatformSettings(trx)],
        'platform',
        changes,
      );
      const [rejection] = rejections;
      if (rejection) throw rejected(rejection, 'settings.update');
      if (accepted.length > 0) {
        await writePlatformSettings(trx, { actorUserId, changes: accepted, rollbackTo, now: clock.now() });
      } else if (rollbackTo !== undefined) {
        throw new ApiError('conflict', NOTHING_TO_RESTORE);
      }
      return view(trx);
    });

  app.get('/platform/settings', (request) => {
    administrator(request);
    return view(db);
  });

  const preview = (read: (trx: Trx) => Promise<SettingChange[]>) =>
    db.transaction().execute(async (trx) => {
      const changes = await read(trx);
      // Checked against what is stored, as when it is saved. A cleared value falls back to the environment's.
      const evaluation = evaluate(config, [await getPlatformSettings(trx)], 'platform', changes);
      const after = withEnvironment(config, evaluation.after);
      return previewOf(trx, null, null, await layersNow(trx), { ...evaluation, after });
    });
  const readRollback = async (trx: Trx, { entryId, to }: RollbackSettings) => {
    const then = await getSettingsAt(trx, null, entryId, to);
    if (!then) throw notFound('settings change');
    return restore(then.entries);
  };

  app.post('/platform/settings/preview', async (request) => {
    administrator(request);
    const { changes } = parse(UpdatePlatformSettings, request.body);
    return preview(() => Promise.resolve(changes));
  });

  app.post('/platform/settings/rollback/preview', async (request) => {
    administrator(request);
    const body = parse(RollbackSettings, request.body);
    return preview((trx) => readRollback(trx, body));
  });

  app.put('/platform/settings', async (request) => {
    const actorUserId = administrator(request);
    const { changes } = parse(UpdatePlatformSettings, request.body);
    return change(actorUserId, () => Promise.resolve({ changes }));
  });

  app.get('/platform/settings/history', async (request) => {
    administrator(request);
    const query = parse(PageQuery, request.query);
    return db.transaction().execute((trx) => listSettingsHistory(trx, null, query));
  });

  app.post('/platform/settings/rollback', async (request) => {
    const actorUserId = administrator(request);
    const body = parse(RollbackSettings, request.body);
    return change(actorUserId, async (trx) => ({
      changes: await readRollback(trx, body),
      rollbackTo: body.entryId,
    }));
  });
}
