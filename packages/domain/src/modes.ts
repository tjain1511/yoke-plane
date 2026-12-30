import {
  type ErrorCode,
  PermissionMode,
  type PermissionModeView,
  type SettingKey,
  type SettingScope,
  type ToolEffect,
} from '@yoke/contracts';
import { err, ok, type Result } from './result.ts';
import type { Resolved, ResolvedSettings } from './settings.ts';

const MODE = 'session.permissionMode';
const BUILTIN = 'tools.builtinEffect';

/** What decides about the modes of a session. */
export interface ModePolicy {
  /** What the harness can do. */
  supported: readonly PermissionMode[];
  mode: Resolved<PermissionMode>;
  /** The rule for the harness's own tools. A session keeps the one it was created with. */
  builtin: Pick<Resolved<ToolEffect>, 'value' | 'source'>;
}

export const modePolicy = (
  settings: ResolvedSettings,
  supported: readonly PermissionMode[],
  builtin: ModePolicy['builtin'] = settings[BUILTIN],
): ModePolicy => ({ supported, mode: settings[MODE], builtin });

/** Why a mode cannot be used. `code` is the error of a request that asks for it. */
export interface ModeProblem {
  code: Extract<ErrorCode, 'mode_not_available' | 'not_allowed_by_policy' | 'setting_locked'>;
  message: string;
  /** The setting that is in the way, and the scope that decided it. */
  setting?: SettingKey;
  scope?: SettingScope;
}

/** Whether a mode can be used at all, whatever the default is. */
function forbidden({ supported, mode, builtin }: ModePolicy, wanted: PermissionMode): ModeProblem | null {
  if (!supported.includes(wanted)) {
    return { code: 'mode_not_available', message: `the harness has no ${wanted} mode` };
  }
  if (Array.isArray(mode.cap) && !mode.cap.includes(wanted)) {
    return {
      code: 'not_allowed_by_policy',
      message: `the ${wanted} mode is not allowed here`,
      setting: MODE,
      scope: mode.cappedBy ?? 'platform',
    };
  }
  if (wanted === 'auto' && builtin.value !== 'allow') {
    return {
      code: 'not_allowed_by_policy',
      message: 'the auto mode is not possible, because built-in tools must not run without asking',
      setting: BUILTIN,
      scope: builtin.source,
    };
  }
  return null;
}

/** The mode of a session that chooses none: what the setting says or, if that cannot be, one that asks. */
function defaultMode(policy: ModePolicy): Result<PermissionMode, ModeProblem> {
  const problem = forbidden(policy, policy.mode.value);
  if (!problem) return ok(policy.mode.value);
  const stricter = (['ask', 'plan'] as const).find((mode) => !forbidden(policy, mode));
  return stricter ? ok(stricter) : err(problem);
}

/** Checks what somebody asks for. Null is always allowed: it follows the settings. */
export function checkMode(policy: ModePolicy, wanted: PermissionMode | null): ModeProblem | null {
  if (wanted === null) return null;
  const problem = forbidden(policy, wanted);
  if (problem) return problem;
  const { lockedBy } = policy.mode;
  const standard = defaultMode(policy);
  if (!lockedBy || (standard.ok && standard.value === wanted)) return null;
  return {
    code: 'setting_locked',
    message: `the permission mode is locked at ${lockedBy} scope`,
    setting: MODE,
    scope: lockedBy,
  };
}

export interface TurnMode {
  used: PermissionMode;
  /** What is left of the choice of the session. */
  kept: PermissionMode | null;
  /** Why it was given up. */
  dropped: ModeProblem | null;
}

/** The mode of the next turn. A choice that the settings do not allow any more is given up. */
export function modeForTurn(
  policy: ModePolicy,
  chosen: PermissionMode | null,
): Result<TurnMode, ModeProblem> {
  const dropped = checkMode(policy, chosen);
  if (chosen !== null && !dropped) return ok({ used: chosen, kept: chosen, dropped: null });
  const standard = defaultMode(policy);
  return standard.ok ? ok({ used: standard.value, kept: null, dropped }) : standard;
}

/** The modes of a harness as somebody may use them, least strict first. */
export function viewModes(policy: ModePolicy): { modes: PermissionModeView[]; defaultMode: PermissionMode } {
  const standard = defaultMode(policy);
  return {
    modes: PermissionMode.options
      .filter((mode) => policy.supported.includes(mode))
      .toReversed()
      .map((mode) => {
        const problem = checkMode(policy, mode);
        return { mode, allowed: !problem, reason: problem && reasonOf(problem) };
      }),
    defaultMode: standard.ok ? standard.value : 'ask',
  };
}

function reasonOf({ code, setting, scope }: ModeProblem): string {
  if (code === 'setting_locked') return `The mode is locked for the whole ${String(scope)}`;
  if (setting === BUILTIN) return `Built-in tools must not run without asking (${String(scope)})`;
  return `Not allowed by the settings of the ${String(scope)}`;
}

/** The rule for the harness's own tools in a mode. No mode allows more than the setting does. */
export const builtinEffectIn = (mode: PermissionMode, effect: ToolEffect): ToolEffect =>
  mode === 'ask' && effect === 'allow' ? 'ask' : effect;
