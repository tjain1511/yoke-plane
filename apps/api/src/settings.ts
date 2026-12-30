import {
  type EffectiveSessionSettings,
  type HarnessKind,
  type SettingKey,
  type SettingRejection,
  type SettingValues,
} from '@yoke/contracts';
import {
  countBusySessions,
  listSettingLayers,
  lockMachineSlots,
  sumRunningSeconds,
  type TenantContext,
  type TenantScope,
  type Trx,
} from '@yoke/db';
import {
  checkBudget,
  monthOf,
  type Resolved,
  type ResolvedSettings,
  resolveSettings,
  SESSION_SETTINGS,
  type SettingLayer,
  SETTINGS,
  validateChange,
  withPlatformDefaults,
} from '@yoke/domain';
import type { ApiConfig } from './config.ts';
import { ApiError } from './http/errors.ts';

export type SettingsConfig = Pick<
  ApiConfig,
  | 'YOKE_ENV'
  | 'YOKE_IDLE_TIMEOUT_SECONDS'
  | 'YOKE_MAX_LIFETIME_SECONDS'
  | 'YOKE_APPROVAL_TIMEOUT_SECONDS'
  | 'YOKE_RESTORE_BUDGET_CHARS'
  | 'YOKE_ENABLED_HARNESSES'
  | 'YOKE_ALLOW_STORED_SUBSCRIPTIONS'
>;

/** The environment decides for the platform until one of its administrators does. */
const platformDefaults = (config: SettingsConfig): Partial<SettingValues> => ({
  'session.idleTimeoutSeconds': config.YOKE_IDLE_TIMEOUT_SECONDS,
  'session.maxLifetimeSeconds': config.YOKE_MAX_LIFETIME_SECONDS,
  'session.approvalTimeoutSeconds': config.YOKE_APPROVAL_TIMEOUT_SECONDS,
  'restore.budgetChars': config.YOKE_RESTORE_BUDGET_CHARS,
  'harness.enabled': [...config.YOKE_ENABLED_HARNESSES],
  'harness.allowStoredSubscriptions': config.YOKE_ALLOW_STORED_SUBSCRIPTIONS,
});

/**
 * Whether this installation knows a harness at all. The scripted one is for development: anywhere else it
 * exists only when `YOKE_ENABLED_HARNESSES` names it, and no setting can bring it back.
 */
export const offersHarness = (
  { YOKE_ENV, YOKE_ENABLED_HARNESSES }: Pick<ApiConfig, 'YOKE_ENV' | 'YOKE_ENABLED_HARNESSES'>,
  harness: HarnessKind,
): boolean => harness !== 'fake' || YOKE_ENV === 'development' || YOKE_ENABLED_HARNESSES.includes(harness);

/** Without the harnesses that are not offered, which an older version let people store. */
export function offeredOnly(config: SettingsConfig, layer: SettingLayer): SettingLayer {
  const entry = layer.entries['harness.enabled'];
  if (!Array.isArray(entry?.value)) return layer;
  const value = (entry.value as HarnessKind[]).filter((harness) => offersHarness(config, harness));
  return { ...layer, entries: { ...layer.entries, 'harness.enabled': { ...entry, value } } };
}

export const withEnvironment = (config: SettingsConfig, layers: readonly SettingLayer[]): SettingLayer[] =>
  withPlatformDefaults(
    layers.map((layer) => offeredOnly(config, layer)),
    platformDefaults(config),
  );

/** Every scope that applies to this project and user, the platform's with the environment under it. */
export const settingLayers = async (
  trx: Trx,
  tenant: TenantScope,
  config: SettingsConfig,
  where: { projectId?: string | undefined; userId?: string | undefined } = {},
): Promise<SettingLayer[]> => withEnvironment(config, await listSettingLayers(trx, tenant, where));

export const loadSettings = async (...args: Parameters<typeof settingLayers>): Promise<ResolvedSettings> =>
  resolveSettings(await settingLayers(...args));

/** The configuration of logins, with what the organization allows. */
export const withLoginSettings = <Config extends SettingsConfig>(
  config: Config,
  settings: ResolvedSettings,
): Config => ({
  ...config,
  YOKE_ALLOW_STORED_SUBSCRIPTIONS: settings['harness.allowStoredSubscriptions'].value,
});

/** What a session keeps. The two `vm.` names are what its sources were called before settings existed. */
export function sessionSettings(settings: ResolvedSettings): EffectiveSessionSettings {
  const idle = settings['session.idleTimeoutSeconds'];
  const lifetime = settings['session.maxLifetimeSeconds'];
  return {
    idleTimeoutSeconds: idle.value,
    maxLifetimeSeconds: lifetime.value,
    sources: { 'vm.idle_timeout': idle.source, 'vm.max_lifetime': lifetime.source },
    settings: Object.fromEntries(SESSION_SETTINGS.map((key) => [key, settings[key]])),
  };
}

/** Adds the limits that a caller asks for this session only, within the locks and caps above it. */
export function withSessionLimits(
  layers: readonly SettingLayer[],
  limits: { idleTimeoutSeconds?: number | undefined; maxLifetimeSeconds?: number | undefined },
): SettingLayer[] {
  const wanted: [SettingKey, number | undefined][] = [
    ['session.idleTimeoutSeconds', limits.idleTimeoutSeconds],
    ['session.maxLifetimeSeconds', limits.maxLifetimeSeconds],
  ];
  const entries: SettingLayer['entries'] = {};
  for (const [key, value] of wanted) {
    if (value === undefined) continue;
    const checked = validateChange(SETTINGS, layers, { key, scope: 'session', value });
    if (!checked.ok) throw rejected(checked.error, 'session.create');
    if (checked.value) entries[key] = checked.value;
  }
  return [...layers, { scope: 'session', entries }];
}

/** The error for a change that may not be made. It is audited as a refusal of `action`. */
export function rejected(
  rejection: SettingRejection,
  action: string,
  target: { type: string; id: string | null } = { type: 'setting', id: rejection.key },
): ApiError {
  const { reason, message, key, causedBy, cap } = rejection;
  const code =
    reason === 'locked'
      ? 'setting_locked'
      : reason === 'over_cap'
        ? 'not_allowed_by_policy'
        : 'validation_failed';
  return new ApiError(code, message, {
    details: {
      setting: key,
      reason,
      ...(causedBy && { scope: causedBy }),
      ...(cap !== undefined && { cap }),
    },
    denial: { action, targetType: target.type, targetId: target.id, detail: { reason, message } },
  });
}

/** Says which setting, and whose value of it, does not allow something. */
export const refusedBy = (
  code: 'not_allowed_by_policy' | 'quota_exceeded' | 'budget_exceeded' | 'harness_not_enabled',
  message: string,
  setting: SettingKey,
  { source }: Resolved,
  details: Record<string, unknown> = {},
): ApiError => new ApiError(code, message, { details: { setting, scope: source, ...details } });

/** Refuses to store anything for a harness that this installation does not have. */
export function requireOffered(config: SettingsConfig, harness: HarnessKind): void {
  if (offersHarness(config, harness)) return;
  throw new ApiError('harness_not_enabled', `the ${harness} harness is not enabled`);
}

export function requireHarness(settings: ResolvedSettings, harness: HarnessKind): void {
  const enabled = settings['harness.enabled'];
  if (enabled.value.includes(harness)) return;
  throw refusedBy(
    'harness_not_enabled',
    `the ${harness} harness is not enabled`,
    'harness.enabled',
    enabled,
    {
      enabled: enabled.value,
    },
  );
}

/**
 * Refuses what would bring another machine when the organization has no place or no hours left for it.
 * Holds the places until the transaction ends, so that concurrent requests are counted one by one.
 */
export async function requireCapacity(
  trx: Trx,
  ctx: TenantContext,
  settings: ResolvedSettings,
  { ownerUserId, sessionId, now }: { ownerUserId: string; sessionId?: string; now: Date },
): Promise<void> {
  const perUser = settings['quota.maxConcurrentSessionsPerUser'];
  const total = settings['quota.maxConcurrentSessionsPerOrganization'];
  if (perUser.value !== null || total.value !== null) {
    await lockMachineSlots(trx, ctx);
    const busy = await countBusySessions(trx, ctx, { userId: ownerUserId, exceptSessionId: sessionId });
    const checks = [
      ['quota.maxConcurrentSessionsPerUser', perUser, busy.user, 'you already have'],
      [
        'quota.maxConcurrentSessionsPerOrganization',
        total,
        busy.organization,
        'the organization already has',
      ],
    ] as const;
    for (const [key, limit, used, who] of checks) {
      if (limit.value === null || used < limit.value) continue;
      const message = `${who} ${String(used)} of ${String(limit.value)} sessions running; end one first`;
      throw refusedBy('quota_exceeded', message, key, limit, { limit: limit.value, used });
    }
  }
  await requireBudget(trx, ctx, settings, now);
}

/** Refuses what would start a machine, or wake one, when the organization has used its hours. */
export async function requireBudget(
  trx: Trx,
  ctx: TenantContext,
  settings: ResolvedSettings,
  now: Date,
): Promise<void> {
  const budget = settings['budget.monthlyMachineHours'];
  if (budget.value === null) return;
  const { exceeded, usedMachineHours } = checkBudget(
    budget.value,
    await sumRunningSeconds(trx, ctx, { ...monthOf(now), now }),
  );
  if (!exceeded) return;
  const message = `the organization used its ${String(budget.value)} machine hours of this month`;
  throw refusedBy('budget_exceeded', message, 'budget.monthlyMachineHours', budget, {
    limit: budget.value,
    used: usedMachineHours,
  });
}
