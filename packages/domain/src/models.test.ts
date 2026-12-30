import type {
  HarnessModel,
  ModelCatalogue,
  ModelChoice,
  SettingEntry,
  SettingKey,
  SettingScope,
} from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import {
  acceptsImages,
  changedChoice,
  checkChoice,
  effortsOf,
  modelForTurn,
  modelPolicy,
  viewModels,
} from './models.ts';
import { resolveSettings } from './settings.ts';

const model = (id: string, more: Partial<HarnessModel> = {}): HarnessModel => ({
  ...{ id, label: id.toUpperCase(), description: null, isDefault: false, efforts: ['low', 'high'] },
  acceptsImages: true,
  ...more,
});
const CATALOGUE: ModelCatalogue = {
  testedWith: '1.0.0',
  models: [
    model('big', { efforts: ['low', 'high', 'max'] }),
    model('small'),
    model('plain', { efforts: [] }),
  ],
};
const NONE: ModelCatalogue = { testedWith: null, models: [] };
const NOTHING: ModelChoice = { model: null, reasoningEffort: null };
const choose = (id: string | null, reasoningEffort: ModelChoice['reasoningEffort'] = null) => ({
  model: id,
  reasoningEffort,
});

type Said = Partial<Record<SettingKey, Partial<SettingEntry>>>;
const policy = (said: Partial<Record<SettingScope, Said>> = {}) =>
  modelPolicy(
    resolveSettings(
      Object.entries(said).map(([scope, entries]) => ({
        scope: scope as SettingScope,
        entries: Object.fromEntries(
          Object.entries(entries).map(([key, entry]) => [key, { locked: false, ...entry }]),
        ),
      })),
    ),
    'fake',
  );
const DEFAULT = 'model.fake.default';
const EFFORT = 'model.fake.effort';
const ALLOWED = 'model.fake.allowed';
const CUSTOM = 'model.allowCustom';

describe('efforts', () => {
  it('knows them by model, and guesses safely where the model is not known', () => {
    expect(effortsOf(CATALOGUE, 'big')).toEqual(['low', 'high', 'max']);
    expect(effortsOf(CATALOGUE, 'plain')).toEqual([]);
    // Any of them may answer.
    expect(effortsOf(CATALOGUE, null)).toEqual([]);
    expect(effortsOf({ ...CATALOGUE, models: CATALOGUE.models.slice(0, 2) }, null)).toEqual(['low', 'high']);
    expect(effortsOf({ ...CATALOGUE, models: [model('own', { isDefault: true })] }, null)).toEqual([
      'low',
      'high',
    ]);
    expect(effortsOf(CATALOGUE, 'brand-new')).toEqual(['low', 'high', 'max']);
    expect(effortsOf(NONE, null)).toEqual([]);
  });

  it('keeps the effort for a new model that has it, and gives it up otherwise', () => {
    const now = choose('big', 'high');
    expect(changedChoice(CATALOGUE, now, { model: 'small' })).toEqual(choose('small', 'high'));
    expect(changedChoice(CATALOGUE, now, { model: 'plain' })).toEqual(choose('plain'));
    expect(changedChoice(CATALOGUE, now, { reasoningEffort: 'max' })).toEqual(choose('big', 'max'));
    expect(changedChoice(CATALOGUE, now, { model: null, reasoningEffort: null })).toEqual(NOTHING);
    expect(changedChoice(CATALOGUE, now, {})).toEqual(now);
  });
});

describe('images', () => {
  it('are refused only by a model that is known not to take them', () => {
    const blind = model('blind', { acceptsImages: false });
    const catalogue = { ...CATALOGUE, models: [...CATALOGUE.models, blind] };
    expect(['big', 'blind', 'brand-new', null].map((id) => acceptsImages(catalogue, id))).toEqual([
      ...[true, false, true, true],
    ]);
    const byDefault = { ...CATALOGUE, models: [{ ...blind, isDefault: true }] };
    expect(acceptsImages(byDefault, null)).toBe(false);
  });
});

describe('asking for a model', () => {
  it('allows every model of the list, others and nothing at all by default', () => {
    for (const choice of [NOTHING, choose('big', 'max'), choose('plain'), choose('brand-new', 'low')]) {
      expect(checkChoice(CATALOGUE, policy(), choice)).toBeNull();
    }
  });

  it('refuses what the model or the harness does not have', () => {
    const code = 'model_not_available';
    expect(checkChoice(CATALOGUE, policy(), choose('small', 'max'))).toMatchObject({ code });
    expect(checkChoice(CATALOGUE, policy(), choose('plain', 'low'))).toMatchObject({ code });
    expect(checkChoice(NONE, policy(), choose('big'))).toMatchObject({ code });
    expect(checkChoice(NONE, policy(), choose(null, 'low'))).toMatchObject({ code });
    expect(checkChoice(NONE, policy(), NOTHING)).toBeNull();
  });

  it('checks an effort without a model against the default model', () => {
    const settings = policy({ organization: { [DEFAULT]: { value: 'big' } } });
    expect(checkChoice(CATALOGUE, settings, choose(null, 'max'))).toBeNull();
    expect(checkChoice(CATALOGUE, policy(), choose(null, 'max'))).toMatchObject({
      code: 'model_not_available',
    });
  });

  it('refuses models that are not on the list of allowed ones, and says who decided', () => {
    const settings = policy({
      organization: { [ALLOWED]: { value: ['big', 'small'] } },
      project: { [ALLOWED]: { value: ['small'] } },
    });
    expect(checkChoice(CATALOGUE, settings, choose('small'))).toBeNull();
    expect(checkChoice(CATALOGUE, settings, choose('big'))).toMatchObject({
      ...{ code: 'not_allowed_by_policy', setting: ALLOWED, scope: 'project' },
    });
  });

  it('refuses models of its own when they are off, even on the list of allowed ones', () => {
    const settings = policy({
      organization: { [CUSTOM]: { value: false } },
      project: { [CUSTOM]: { value: true }, [ALLOWED]: { value: ['brand-new', 'big'] } },
    });
    expect(checkChoice(CATALOGUE, settings, choose('brand-new'))).toMatchObject({
      ...{ code: 'not_allowed_by_policy', setting: CUSTOM },
    });
    expect(checkChoice(CATALOGUE, settings, choose('big'))).toBeNull();
  });

  it('lets nobody leave a locked default, except to itself', () => {
    const settings = policy({
      organization: { [DEFAULT]: { value: 'big', locked: true }, [EFFORT]: { value: 'high', locked: true } },
      user: { [DEFAULT]: { value: 'small' } },
    });
    expect(checkChoice(CATALOGUE, settings, choose('small'))).toMatchObject({
      ...{ code: 'setting_locked', setting: DEFAULT, scope: 'organization' },
    });
    expect(checkChoice(CATALOGUE, settings, choose('big', 'high'))).toBeNull();
    expect(checkChoice(CATALOGUE, settings, choose('big', 'low'))).toMatchObject({
      ...{ code: 'setting_locked', setting: EFFORT, scope: 'organization' },
    });
  });
});

describe('the model of a turn', () => {
  const used = (choice: ModelChoice, settings = policy()) => {
    const result = modelForTurn(CATALOGUE, settings, choice);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  };

  it('leaves it to the harness when nobody says anything', () => {
    expect(used(NOTHING)).toEqual({ used: NOTHING, kept: NOTHING, dropped: null });
  });

  it('takes the most specific default, and the choice of the session over it', () => {
    const settings = policy({
      organization: { [DEFAULT]: { value: 'small' }, [EFFORT]: { value: 'high' } },
      user: { [DEFAULT]: { value: 'big' } },
    });
    expect(used(NOTHING, settings)).toEqual({ used: choose('big', 'high'), kept: NOTHING, dropped: null });
    expect(used(choose('small', 'low'), settings).used).toEqual(choose('small', 'low'));
    // An effort that the model does not have is only a wish.
    expect(used(choose('plain'), settings).used).toEqual(choose('plain'));
  });

  it('gives up a choice that is not allowed any more', () => {
    const settings = policy({ organization: { [ALLOWED]: { value: ['small'] } } });
    expect(used(choose('big', 'max'), settings)).toMatchObject({
      ...{ used: choose('small'), kept: NOTHING, dropped: { setting: ALLOWED } },
    });
    const locked = policy({ organization: { [EFFORT]: { value: 'low', locked: true } } });
    expect(used(choose('big', 'max'), locked)).toMatchObject({
      ...{ used: choose('big', 'low'), kept: choose('big'), dropped: { code: 'setting_locked' } },
    });
  });

  it('never uses a default that is not allowed, nor the one of the harness', () => {
    const settings = policy({
      organization: { [ALLOWED]: { value: ['small', 'big'] } },
      user: { [DEFAULT]: { value: 'plain' } },
    });
    expect(used(NOTHING, settings).used.model).toBe('small');
    const nothingLeft = policy({
      organization: { [ALLOWED]: { value: ['brand-new'] }, [CUSTOM]: { value: false } },
    });
    expect(modelForTurn(CATALOGUE, nothingLeft, NOTHING)).toMatchObject({
      ...{ ok: false, error: { code: 'not_allowed_by_policy' } },
    });
  });
});

describe('what a client shows', () => {
  it('describes every model, and why some cannot be chosen', () => {
    expect(viewModels(CATALOGUE, policy())).toMatchObject({
      ...{ harness: 'fake', testedWith: '1.0.0', customAllowed: true, default: NOTHING, effortLocked: null },
      models: [{ id: 'big', allowed: true, reason: null }, { id: 'small' }, { id: 'plain' }],
      customEfforts: ['low', 'high', 'max'],
    });
    const settings = policy({
      organization: { [ALLOWED]: { value: ['small', 'brand-new'] }, [EFFORT]: { locked: true } },
    });
    expect(viewModels(CATALOGUE, settings)).toMatchObject({
      models: [
        { id: 'big', allowed: false, reason: 'Not allowed by the settings of the organization' },
        { id: 'small', allowed: true },
        { id: 'plain', allowed: false },
        { id: 'brand-new', label: 'brand-new', allowed: true },
      ],
      ...{ customAllowed: false, default: choose('small'), defaultEfforts: ['low', 'high'] },
      effortLocked: 'Locked for the whole organization',
    });
    const locked = viewModels(CATALOGUE, policy({ platform: { [DEFAULT]: { value: 'big', locked: true } } }));
    expect(locked.models.map(({ allowed }) => allowed)).toEqual([true, false, false]);
    expect(locked.customAllowed).toBe(false);
  });

  it('offers nothing where the adapter lists nothing', () => {
    const view = viewModels(NONE, modelPolicy(resolveSettings([]), 'antigravity'));
    expect(view).toMatchObject({ models: [], customAllowed: false, defaultEfforts: [], default: NOTHING });
  });
});
