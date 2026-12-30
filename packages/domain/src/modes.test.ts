import type { PermissionMode, SettingEntry, SettingKey, SettingScope } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { decideInMode, decideTool } from './connectors.ts';
import { builtinEffectIn, checkMode, modeForTurn, modePolicy, viewModes } from './modes.ts';
import { resolveSettings } from './settings.ts';

const MODE = 'session.permissionMode';
const BUILTIN = 'tools.builtinEffect';
type Said = Partial<Record<SettingKey, Partial<SettingEntry>>>;
const ALL: readonly PermissionMode[] = ['plan', 'ask', 'auto'];
const policy = (said: Partial<Record<SettingScope, Said>> = {}, supported = ALL) =>
  modePolicy(
    resolveSettings(
      Object.entries(said).map(([scope, entries]) => ({
        scope: scope as SettingScope,
        entries: Object.fromEntries(
          Object.entries(entries).map(([key, entry]) => [key, { locked: false, ...entry }]),
        ),
      })),
    ),
    supported,
  );
const used = (...args: Parameters<typeof modeForTurn>) => {
  const result = modeForTurn(...args);
  return result.ok ? result.value.used : result.error.code;
};

describe('the mode of a turn', () => {
  it('is auto unless something says otherwise, and any mode can be chosen', () => {
    expect(used(policy(), null)).toBe('auto');
    for (const mode of ALL) {
      expect(checkMode(policy(), mode)).toBeNull();
      expect(used(policy(), mode)).toBe(mode);
    }
    expect(used(policy({ project: { [MODE]: { value: 'plan' } } }), null)).toBe('plan');
  });

  it('comes as near to the default as the allowed modes let it', () => {
    const capped = policy({ organization: { [MODE]: { cap: ['ask', 'plan'] } } });
    expect(used(capped, null)).toBe('ask');
    expect(checkMode(capped, 'plan')).toBeNull();
    expect(checkMode(capped, 'auto')).toMatchObject({
      ...{ code: 'not_allowed_by_policy', setting: MODE, scope: 'organization' },
    });
    expect(modeForTurn(capped, 'auto')).toMatchObject({
      value: { used: 'ask', kept: null, dropped: { code: 'not_allowed_by_policy' } },
    });
  });

  it('cannot be chosen where it is locked', () => {
    const locked = policy({ organization: { [MODE]: { value: 'ask', locked: true } } });
    expect(checkMode(locked, 'ask')).toBeNull();
    for (const mode of ['auto', 'plan'] as const) {
      expect(checkMode(locked, mode)).toMatchObject({ code: 'setting_locked', scope: 'organization' });
      expect(used(locked, mode)).toBe('ask');
    }
  });

  it('is never auto where built-in tools have to ask', () => {
    for (const entry of [{ value: 'ask' }, { cap: ['deny', 'ask'] }, { value: 'deny' }]) {
      const strict = policy({ organization: { [BUILTIN]: entry } });
      expect(used(strict, null)).toBe('ask');
      expect(checkMode(strict, 'auto')).toMatchObject({ setting: BUILTIN, scope: 'organization' });
    }
    // Also not when that is what is locked.
    const both = policy({
      organization: { [BUILTIN]: { value: 'ask' }, [MODE]: { value: 'auto', locked: true } },
    });
    expect(used(both, null)).toBe('ask');
    expect(checkMode(both, 'ask')).toBeNull();
    const only = policy({ organization: { [BUILTIN]: { value: 'ask' }, [MODE]: { cap: ['auto'] } } });
    expect(used(only, null)).toBe('not_allowed_by_policy');
  });

  it('is one that the harness has', () => {
    const planless = policy({}, ['ask', 'auto']);
    expect(checkMode(planless, 'plan')).toMatchObject({ code: 'mode_not_available' });
    expect(viewModes(planless).modes.map(({ mode }) => mode)).toEqual(['auto', 'ask']);
  });

  it('is shown with the reason that rules it out', () => {
    const strict = policy({ organization: { [BUILTIN]: { value: 'ask' } } });
    expect(viewModes(strict)).toEqual({
      modes: [
        {
          mode: 'auto',
          allowed: false,
          reason: 'Built-in tools must not run without asking (organization)',
        },
        { mode: 'ask', allowed: true, reason: null },
        { mode: 'plan', allowed: true, reason: null },
      ],
      defaultMode: 'ask',
    });
  });

  it('never allows built-in tools more than the setting does', () => {
    const effects = ['allow', 'ask', 'deny'] as const;
    expect(effects.map((effect) => builtinEffectIn('ask', effect))).toEqual(['ask', 'ask', 'deny']);
    expect(effects.map((effect) => builtinEffectIn('auto', effect))).toEqual([...effects]);
    expect(effects.map((effect) => builtinEffectIn('plan', effect))).toEqual([...effects]);
  });
});

describe('connector tools in a mode', () => {
  const decide = (
    mode: PermissionMode,
    rules: Partial<Parameters<typeof decideTool>[0]> = {},
    mayAllow = true,
  ) => {
    const { readOnly = false } = rules;
    const policy = { defaultEffect: 'ask', allowReadOnly: false, locked: false } as const;
    const decision = decideTool({
      policy,
      connectorRule: undefined,
      userRule: undefined,
      readOnly,
      ...rules,
    });
    return decideInMode(decision, { mode, readOnly, mayAllow });
  };
  const ask = { defaultEffect: 'ask', allowReadOnly: false } as const;

  it('auto covers only what nobody decided about', () => {
    expect(decide('ask').effect).toBe('ask');
    expect(decide('auto').effect).toBe('allow');
    expect(decide('auto', { connectorRule: { effect: 'ask', locked: false } }).effect).toBe('ask');
    expect(decide('auto', { userRule: 'ask' }).effect).toBe('ask');
    expect(decide('auto', { policy: { ...ask, locked: true } }).effect).toBe('ask');
    expect(decide('auto', { policy: { ...ask, defaultEffect: 'deny', locked: false } }).effect).toBe('deny');
    // The organization does not let connectors run tools unasked.
    expect(decide('auto', {}, false).effect).toBe('ask');
  });

  it('plan leaves what only reads', () => {
    expect(decide('plan')).toEqual({ effect: 'deny', planned: true });
    expect(decide('plan', { connectorRule: { effect: 'allow', locked: false } })).toEqual({
      effect: 'deny',
      planned: true,
    });
    expect(decide('plan', { readOnly: true })).toEqual({ effect: 'ask', planned: false });
    expect(decide('plan', { connectorRule: { effect: 'deny', locked: false } })).toEqual({
      effect: 'deny',
      planned: false,
    });
  });
});
