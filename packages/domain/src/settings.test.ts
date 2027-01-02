import {
  type SettingChange,
  type SettingEntry,
  SettingKey,
  type SettingRejection,
  type SettingScope,
  SETTING_VALUES,
  type SettingValues,
} from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import {
  describeSetting,
  isOverridden,
  resolveSettings,
  type SettingLayer,
  SETTINGS,
  validateChange,
  withPlatformDefaults,
} from './settings.ts';

const IDLE = 'session.idleTimeoutSeconds';
const LIFETIME = 'session.maxLifetimeSeconds';
const EFFECT = 'tools.builtinEffect';
const ENABLED = 'harness.enabled';
const PROFILES = 'provider.allowedProfileIds';
const QUOTA = 'quota.maxConcurrentSessionsPerUser';
const id = (digit: number) => `00000000-0000-4000-8000-00000000000${String(digit)}`;

type Said = Partial<Record<SettingKey, Partial<SettingEntry>>>;
const layer = (scope: SettingScope, said: Said): SettingLayer => ({
  scope,
  entries: Object.fromEntries(Object.entries(said).map(([key, entry]) => [key, { locked: false, ...entry }])),
});
const resolved = <Key extends SettingKey>(key: Key, ...layers: SettingLayer[]) =>
  resolveSettings(layers)[key];

/** The layers after a change, or why it was refused. */
function change(
  layers: SettingLayer[],
  scope: SettingScope,
  input: SettingChange,
): SettingLayer[] | SettingRejection {
  const result = validateChange(SETTINGS, layers, { ...input, scope });
  if (!result.ok) return result.error;
  const own = layers.find((candidate) => candidate.scope === scope);
  const entries = { ...own?.entries };
  if (result.value) entries[input.key] = result.value;
  else Reflect.deleteProperty(entries, input.key);
  return [...layers.filter((candidate) => candidate !== own), { scope, entries }];
}

describe('resolution', () => {
  it('starts from the defaults of the registry', () => {
    const settings = resolveSettings([]);
    for (const key of SettingKey.options) {
      expect(settings[key]).toMatchObject({
        value: SETTINGS[key].default,
        source: 'platform',
        capped: false,
      });
    }
  });

  it('lets the most specific scope win', () => {
    const organization = layer('organization', { [IDLE]: { value: 1200 } });
    const project = layer('project', { [IDLE]: { value: 300 } });
    const user = layer('user', { [IDLE]: { value: 240 } });
    const session = layer('session', { [IDLE]: { value: 180 } });
    expect(resolved(IDLE, organization, project)).toMatchObject({ value: 300, source: 'project' });
    expect(resolved(IDLE, organization)).toMatchObject({ value: 1200, source: 'organization' });
    expect(resolved(IDLE)).toMatchObject({ value: 900, source: 'platform' });
    // Whatever the order of the layers.
    expect(resolved(IDLE, user, project, organization)).toMatchObject({ value: 240, source: 'user' });
    expect(resolved(IDLE, session, user, organization)).toMatchObject({ value: 180, source: 'session' });
  });

  it('lets a lock that comes later override what is set below', () => {
    const project = layer('project', { [IDLE]: { value: 300 } });
    const user = layer('user', { [IDLE]: { value: 60, locked: true } });
    const organization = layer('organization', { [IDLE]: { value: 1800, locked: true } });
    expect(resolved(IDLE, organization, project, user)).toEqual({
      value: 1800,
      source: 'organization',
      capped: false,
      lockedBy: 'organization',
    });
  });

  it('lets a lock that comes later override a cap that was set below', () => {
    const organization = layer('organization', { [IDLE]: { value: 1800, locked: true } });
    const project = layer('project', { [IDLE]: { cap: 60 } });
    expect(resolved(IDLE, organization, project)).toEqual({
      ...{ value: 1800, source: 'organization', capped: false, lockedBy: 'organization' },
    });
  });

  it('locks an inherited value too', () => {
    const organization = layer('organization', { [IDLE]: { locked: true } });
    const project = layer('project', { [IDLE]: { value: 300 } });
    expect(resolved(IDLE, organization, project)).toMatchObject({
      value: 900,
      source: 'platform',
      lockedBy: 'organization',
    });
  });

  it.each<[string, SettingLayer[], object]>([
    [
      'cuts down a larger value',
      [
        layer('organization', { [LIFETIME]: { cap: 3600 } }),
        layer('project', { [LIFETIME]: { value: 7200 } }),
      ],
      { value: 3600, source: 'organization', capped: true, cap: 3600, cappedBy: 'organization' },
    ],
    [
      'leaves a smaller value',
      [layer('organization', { [LIFETIME]: { cap: 3600 } }), layer('project', { [LIFETIME]: { value: 60 } })],
      { value: 60, source: 'project', capped: false, cap: 3600, cappedBy: 'organization' },
    ],
    [
      'cuts down the default',
      [layer('organization', { [LIFETIME]: { cap: 3600 } })],
      { value: 3600, source: 'organization', capped: true, cap: 3600, cappedBy: 'organization' },
    ],
    [
      'the lowest one counts',
      [
        layer('platform', { [LIFETIME]: { cap: 1800 } }),
        layer('organization', { [LIFETIME]: { cap: 3600 } }),
      ],
      { value: 1800, source: 'platform', capped: true, cap: 1800, cappedBy: 'platform' },
    ],
  ])('a cap: %s', (_name, layers, expected) => {
    expect(resolved(LIFETIME, ...layers)).toEqual(expected);
  });

  it('treats no limit as more than any cap', () => {
    expect(resolved(QUOTA).value).toBeNull();
    expect(resolved(QUOTA, layer('platform', { [QUOTA]: { cap: 5 } }))).toMatchObject({
      value: 5,
      capped: true,
    });
  });

  it('falls back to the strictest choice that is left', () => {
    const connectors = 'connector.defaultEffect';
    const platform = layer('platform', { [connectors]: { cap: ['ask', 'deny'] } });
    const allows = layer('organization', { [connectors]: { value: 'allow' } });
    expect(resolved(connectors, platform, allows)).toMatchObject({ value: 'deny', capped: true });
  });

  it('has a value also when a later cap above leaves nothing of the one below', () => {
    const platform = layer('platform', { [EFFECT]: { cap: ['ask', 'allow'] } });
    const organization = layer('organization', { [EFFECT]: { cap: ['deny'] } });
    expect(resolved(EFFECT, platform, organization)).toMatchObject({ value: 'ask', cap: ['ask'] });
  });

  it('falls back to the nearest one where the default allows the most', () => {
    const organization = layer('organization', { [EFFECT]: { cap: ['ask', 'deny'] } });
    const allow = layer('project', { [EFFECT]: { value: 'allow' } });
    expect(resolved(EFFECT, organization, allow)).toMatchObject({ value: 'ask', source: 'organization' });
    expect(resolved(EFFECT, organization)).toMatchObject({ value: 'ask', capped: true });
  });
});

describe('settings that only narrow', () => {
  const platform = layer('platform', { [ENABLED]: { value: ['fake', 'codex'] } });

  it('keeps what every scope allows', () => {
    const organization = layer('organization', { [ENABLED]: { value: ['codex', 'claude-code'] } });
    const project = layer('project', { [ENABLED]: { value: ['fake'] } });
    expect(resolved(ENABLED, platform, organization)).toMatchObject({
      value: ['codex'],
      source: 'organization',
      capped: true,
      cap: ['codex'],
    });
    expect(resolved(ENABLED, platform, organization, project).value).toEqual([]);
  });

  it('never turns a switch back on', () => {
    const key = 'connector.allowPersonal';
    const off = layer('platform', { [key]: { value: false } });
    const on = layer('organization', { [key]: { value: true } });
    expect(resolved(key, off, on).value).toBe(false);
    expect(resolved(key, on).value).toBe(true);
    expect(change([off], 'organization', { key, value: true })).toMatchObject({
      reason: 'over_cap',
      cap: false,
    });
  });

  it('reads an empty list of profiles as all, and never empties one by narrowing', () => {
    const organization = layer('organization', { [PROFILES]: { value: [id(1)] } });
    const project = layer('project', { [PROFILES]: { value: [id(2)] } });
    expect(resolved(PROFILES).cap).toBeUndefined();
    expect(resolved(PROFILES, project).value).toEqual([id(2)]);
    expect(resolved(PROFILES, organization, project).value).toEqual([id(1)]);
    expect(change([organization], 'project', { key: PROFILES, value: [] })).toMatchObject({
      reason: 'over_cap',
    });
    expect(change([organization], 'project', { key: PROFILES, value: [id(1)] })).toHaveLength(2);
  });

  it('lets a person only lower their budget, and nobody who has no limit above', () => {
    const own = 'budget.monthlyCostMicrosPerUser';
    const organization = layer('organization', { [own]: { value: 50 } });
    const user = (value: number) => layer('user', { [own]: { value } });
    expect(resolved(own, organization, user(20))).toMatchObject({ value: 20, source: 'user', capped: false });
    // Set before the organization had a limit.
    expect(resolved(own, organization, user(80))).toMatchObject({ value: 50, capped: true });
    expect(resolved(own, user(80))).toMatchObject({ value: 80, source: 'user' });
    for (const value of [80, null]) {
      expect(change([organization], 'user', { key: own, value })).toMatchObject({
        ...{ reason: 'over_cap', causedBy: 'organization', cap: 50 },
      });
    }
    expect(change([organization], 'user', { key: own, value: 0 })).toHaveLength(2);
  });

  it('lets the platform replace the default', () => {
    expect(change([], 'platform', { key: ENABLED, value: ['fake'] })).toHaveLength(1);
    expect(change([], 'organization', { key: ENABLED, value: ['fake'] })).toMatchObject({
      reason: 'over_cap',
      causedBy: 'platform',
    });
    expect(resolved(ENABLED, platform)).toMatchObject({ value: ['fake', 'codex'], capped: false });
  });
});

describe('changes', () => {
  const capped = layer('organization', { [LIFETIME]: { value: 1800, cap: 3600 } });
  const locked = layer('organization', { [IDLE]: { value: 1800, locked: true } });

  it.each<[string, SettingLayer[], SettingScope, SettingChange, Partial<SettingRejection>]>([
    [
      'a locked setting',
      [locked],
      'project',
      { key: IDLE, value: 60 },
      { reason: 'locked', causedBy: 'organization' },
    ],
    ['the lock itself', [locked], 'user', { key: IDLE, locked: false }, { reason: 'locked' }],
    [
      'more than the cap',
      [capped],
      'project',
      { key: LIFETIME, value: 3601 },
      {
        reason: 'over_cap',
        causedBy: 'organization',
        cap: 3600,
        message: 'session.maxLifetimeSeconds exceeds the organization cap of 3600',
      },
    ],
    ['a cap above the cap', [capped], 'project', { key: LIFETIME, cap: 7200 }, { reason: 'over_cap' }],
    [
      'no limit under a cap',
      [layer('platform', { [QUOTA]: { cap: 3 } })],
      'organization',
      { key: QUOTA, value: null },
      { reason: 'over_cap' },
    ],
    ['a scope that does not fit', [], 'project', { key: QUOTA, value: 1 }, { reason: 'scope_not_allowed' }],
    ['a word for a number', [], 'organization', { key: IDLE, value: '900' }, { reason: 'invalid_value' }],
    ['a fraction', [], 'organization', { key: IDLE, value: 1.5 }, { reason: 'invalid_value' }],
    ['a value out of range', [], 'organization', { key: IDLE, value: 0 }, { reason: 'invalid_value' }],
    [
      'a choice that does not exist',
      [],
      'organization',
      { key: EFFECT, value: 'maybe' },
      { reason: 'invalid_value' },
    ],
    ['a cap out of range', [], 'organization', { key: IDLE, cap: 0 }, { reason: 'invalid_value' }],
    ['a cap of the wrong kind', [], 'organization', { key: IDLE, cap: ['x'] }, { reason: 'invalid_value' }],
    ['a cap without choices', [], 'organization', { key: EFFECT, cap: [] }, { reason: 'invalid_value' }],
    ['a cap where there is none', [], 'organization', { key: ENABLED, cap: ['fake'] }, { reason: 'no_cap' }],
    [
      'a lock where there is none',
      [],
      'organization',
      { key: ENABLED, locked: true },
      { reason: 'not_lockable' },
    ],
  ])('refuses %s', (_name, layers, scope, input, expected) => {
    expect(change(layers, scope, input)).toMatchObject({ key: input.key, ...expected });
  });

  it('does not bind the scope that sets the lock or the cap', () => {
    expect(change([locked], 'organization', { key: IDLE, value: 60 })).toEqual([
      layer('organization', { [IDLE]: { value: 60, locked: true } }),
    ]);
    expect(change([capped], 'organization', { key: LIFETIME, value: 7200 })).toHaveLength(1);
  });

  it('changes only the parts that are given', () => {
    expect(change([capped], 'organization', { key: LIFETIME, clear: true })).toEqual([
      layer('organization', { [LIFETIME]: { cap: 3600 } }),
    ]);
    expect(change([capped], 'organization', { key: LIFETIME, cap: null })).toEqual([
      layer('organization', { [LIFETIME]: { value: 1800 } }),
    ]);
    expect(change([locked], 'organization', { key: IDLE, clear: true, locked: false })).toEqual([
      layer('organization', {}),
    ]);
  });

  it('is felt below in one step: a value set earlier no longer counts', () => {
    const project = layer('project', { [LIFETIME]: { value: 7200 } });
    const after = change([project], 'organization', { key: LIFETIME, cap: 3600 });
    if (!Array.isArray(after)) throw new Error(after.message);
    expect(resolved(LIFETIME, ...after)).toMatchObject({ value: 3600, capped: true });
  });
});

it('puts what administrators stored over what the environment says', () => {
  const stored = layer('platform', { [IDLE]: { value: 60 }, [LIFETIME]: { cap: 600 } });
  const layers = withPlatformDefaults([stored], { [IDLE]: 20, [LIFETIME]: 90, [EFFECT]: 'deny' });
  expect(resolved(IDLE, ...layers).value).toBe(60);
  expect(resolved(LIFETIME, ...layers)).toMatchObject({ value: 90, cap: 600 });
  expect(resolved(EFFECT, ...layers)).toMatchObject({ value: 'deny', source: 'platform' });
});

it('finds the values that a change would override', () => {
  const lock = resolved(IDLE, layer('organization', { [IDLE]: { value: 60, locked: true } }));
  expect([60, 90].map((held) => isOverridden(IDLE, held, lock))).toEqual([false, true]);
  const cap = resolved(IDLE, layer('organization', { [IDLE]: { cap: 60 } }));
  expect([30, 60, 90].map((held) => isOverridden(IDLE, held, cap))).toEqual([false, false, true]);
});

describe('the registry', () => {
  it.each(SettingKey.options)('%s describes itself', (key) => {
    const definition = SETTINGS[key];
    expect(SETTING_VALUES[key].safeParse(definition.default).success).toBe(true);
    const description = describeSetting(key);
    expect(description.title).not.toBe('');
    expect(description.description).toMatch(/\.$/);
    // Where each scope can only lower a number, its value is the cap.
    expect(description.capKind === 'max').toBe(description.type === 'number' && !description.narrows);
    if (description.type === 'number') expect(description.maximum).toBeGreaterThan(description.minimum ?? 0);
  });

  // History and previews show values, so a setting must not be able to hold a secret.
  it.each<[SettingKey, unknown]>([
    ['harness.enabled', ['hunter2']],
    ['provider.allowedProfileIds', ['hunter2']],
    ['usage.hourlyRateMicros', { hunter2: 1 }],
    ['usage.hourlyRateMicros', { [id(1)]: 'hunter2' }],
    // The name of a model is one word that nobody can check, because new models appear.
    // Every commit shows the name of its author to all who read it, so that one is no secret.
    ...SettingKey.options
      .filter((key) => key !== 'git.commitName')
      .map((key): [SettingKey, unknown] => [key, key.startsWith('model.') ? '--my secret' : 'hunter2']),
    ['git.branchPattern', 'yoke/{id} my secret'],
    ['git.branchPattern', 'yoke/{id}-{secret}'],
    ['git.branchPattern', '/{id}'],
  ])('%s takes no free text', (key, value) => {
    expect(SETTING_VALUES[key].safeParse(value).success).toBe(false);
  });

  it('types a value by its key', () => {
    const value: SettingValues['harness.enabled'] = resolveSettings([])[ENABLED].value;
    expect(value).toEqual([]);
  });
});
