import type { HarnessModelsView, HarnessView, ProviderProfileView } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { projects } from '../../demo/demo-data.ts';
import { harnessModels } from '../../demo/demo-models.ts';
import {
  ACCOUNT_IDS,
  harnessAccounts,
  harnesses,
  listProfiles,
  PROFILE_IDS,
  providerDetails,
  SESSION_DEFAULTS,
} from '../../demo/demo-settings.ts';
import {
  accountOptions,
  chooseAccount,
  chooseHarness,
  chooseMode,
  chooseModel,
  chooseProject,
  chooseProvider,
  offeredProviders,
} from './choices.ts';

const [website, platform] = projects(0);
if (!website || !platform) throw new Error('no example projects');
const all = harnesses(harnessAccounts(0));
const claude = all.find(({ kind }) => kind === 'claude-code');
const view = harnessModels().find(({ harness }) => harness === 'claude-code');
if (!claude || !view) throw new Error('no example harness');
const without = (kind: string) => all.filter((harness) => harness.kind !== kind);

it('takes the last project while it exists, else the first', () => {
  expect(chooseProject([website, platform], { projectId: platform.id })).toBe(platform);
  expect(chooseProject([website], { projectId: platform.id })).toBe(website);
  expect(chooseProject([], {})).toBeNull();
});

describe('the harness', () => {
  it('is the last one, else a real one, else the scripted one', () => {
    expect(chooseHarness(all, { harness: 'fake' })?.kind).toBe('fake');
    expect(chooseHarness(all, {})?.kind).toBe('claude-code');
    expect(chooseHarness(without('claude-code'), { harness: 'claude-code' })?.kind).toBe('fake');
    // Needs an account.
    expect(chooseHarness(all, { harness: 'codex' })?.kind).toBe('claude-code');
  });

  it('is one to connect when none can be used', () => {
    const bare = all.map((item): HarnessView => ({ ...item, accounts: [], enabled: item.kind !== 'fake' }));
    expect(chooseHarness(bare, {})?.kind).toBe('claude-code');
    expect(chooseHarness(bare, { harness: 'codex' })?.kind).toBe('codex');
    expect(chooseHarness([], {})).toBeNull();
  });
});

it('asks for an account only when there are several', () => {
  const options = accountOptions({ ...claude, accounts: claude.accounts.toReversed() }, []);
  // The person's own first.
  expect(options.map(({ value }) => value)).toEqual([ACCOUNT_IDS.own, ACCOUNT_IDS.shared]);
  expect(chooseAccount(options, undefined)?.value).toBe(ACCOUNT_IDS.own);
  expect(chooseAccount(options, ACCOUNT_IDS.shared)?.value).toBe(ACCOUNT_IDS.shared);
  expect(chooseAccount(options, 'gone')?.value).toBe(ACCOUNT_IDS.own);
  expect(chooseAccount(options.slice(0, 1), ACCOUNT_IDS.own)).toBeNull();
});

describe('the provider', () => {
  const profile = (id: string, change: Partial<ProviderProfileView> = {}): ProviderProfileView => {
    const [example] = listProfiles(providerDetails(0)).items;
    if (!example) throw new Error('no example profile');
    return { ...example, disabled: false, projectId: null, capabilities: {}, ...change, id };
  };
  const chosen = (profiles: ProviderProfileView[], last?: string, defaults = SESSION_DEFAULTS) => {
    const offered = offeredProviders(profiles, website, claude, defaults);
    const wish = last === undefined ? {} : { providerProfileId: last };
    return chooseProvider(offered, claude, wish, defaults)?.id;
  };
  const a = profile(PROFILE_IDS.team);
  const b = profile(PROFILE_IDS.local);

  it('is the last one, else the default of the settings, else the first that works', () => {
    expect(chosen([a, b], a.id)).toBe(a.id);
    expect(chosen([a, b])).toBe(b.id);
    expect(chosen([a])).toBe(a.id);
    expect(chosen([])).toBeUndefined();
  });

  it('is never one that cannot be used', () => {
    expect(chosen([{ ...a, disabled: true }, b], a.id)).toBe(b.id);
    expect(chosen([{ ...a, projectId: platform.id }, b], a.id)).toBe(b.id);
    expect(chosen([{ ...a, capabilities: { harnesses: ['codex'] } }, b], a.id)).toBe(b.id);
    const onlyB = { ...SESSION_DEFAULTS, provider: { allowedProfileIds: [b.id], defaultProfileIds: {} } };
    expect(chosen([a, b], a.id, onlyB)).toBe(b.id);
    expect(offeredProviders([a], website, claude, onlyB)[0]?.problem).toBe(
      'not allowed by your organization',
    );
  });
});

describe('model and mode', () => {
  const wish = (model: string | null, reasoningEffort: 'high' | null = null) => ({
    harnesses: { 'claude-code': { model, reasoningEffort } },
  });
  const [first] = view.models;
  const forbidden = (change: Partial<HarnessModelsView>): HarnessModelsView => ({ ...view, ...change });

  it('are remembered per harness while they are allowed', () => {
    const id = first?.id ?? '';
    expect(chooseModel(view, wish(id)).model).toBe(id);
    const locked = forbidden({
      models: view.models.map((model) => ({ ...model, allowed: false })),
      customAllowed: false,
    });
    expect(chooseModel(locked, wish(id, 'high'))).toEqual({ model: null, reasoningEffort: null });
    expect(chooseModel(forbidden({ customAllowed: true }), wish('my-model')).model).toBe('my-model');
    expect(chooseModel(forbidden({ customAllowed: false }), wish('my-model')).model).toBeNull();
    expect(chooseModel(undefined, wish(id))).toEqual({ model: null, reasoningEffort: null });
    expect(chooseModel(view, {})).toEqual({ model: null, reasoningEffort: null });
  });

  it('give up an effort that is locked or that the model does not have', () => {
    const fits = forbidden({ defaultEfforts: ['high'], effortLocked: null });
    expect(chooseModel(fits, wish(null, 'high')).reasoningEffort).toBe('high');
    expect(chooseModel({ ...fits, defaultEfforts: ['low'] }, wish(null, 'high')).reasoningEffort).toBeNull();
    expect(chooseModel({ ...fits, effortLocked: 'locked' }, wish(null, 'high')).reasoningEffort).toBeNull();
  });

  it('follow the settings when the last mode is not allowed', () => {
    expect(chooseMode(view, { permissionMode: 'plan' })).toBe('plan');
    const noPlan = view.modes.map((item) => ({ ...item, allowed: item.mode !== 'plan' }));
    expect(chooseMode(forbidden({ modes: noPlan }), { permissionMode: 'plan' })).toBeNull();
    expect(chooseMode(view, {})).toBeNull();
  });
});
