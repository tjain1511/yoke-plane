import { SettingKey, type SettingView } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { createDemoGovernance } from '../../demo/demo-governance.ts';
import { ME, PROJECT_ID } from '../../demo/demo-data.ts';
import { PROFILE_IDS } from '../../demo/demo-settings.ts';
import { changeOf, draftOf, rejectedField } from './setting-draft.ts';
import {
  boundAt,
  describeChange,
  describeRejection,
  formatEntry,
  formatValue,
  groupSettings,
  type Names,
  whyFixed,
} from './setting-text.ts';

const demo = createDemoGovernance(Date.now(), { ...ME, platformAdmin: true });
async function settingsOf(path: string): Promise<SettingView[]> {
  const answer = demo.route('GET', new URL(`http://test.invalid/api/v1/${path}`), undefined);
  const { settings } = (await answer?.json()) as { settings: SettingView[] };
  return settings;
}
const organization = await settingsOf('orgs/acme/settings');
const project = await settingsOf(`orgs/acme/settings?projectId=${PROJECT_ID}`);
const platform = await settingsOf('platform/settings');
const find = (settings: SettingView[], key: SettingKey) => {
  const setting = settings.find((item) => item.key === key);
  if (!setting) throw new Error(`no ${key}`);
  return setting;
};
const names: Names = {
  profiles: new Map([[PROFILE_IDS.team, 'team-eu']]),
  aboutProfiles: new Map(),
  models: new Map([['codex', new Map([['gpt-6-luna', 'GPT-6 Luna']])]]),
};

describe('a form from the registry', () => {
  it.each(SettingKey.options)('can be filled and read back for %s without a change', (key) => {
    for (const setting of [organization, project, platform].map((settings) => find(settings, key))) {
      expect(changeOf(setting, draftOf(setting))).toEqual({ change: null, problems: {} });
    }
  });

  it('puts every setting in a group, once', () => {
    const grouped = groupSettings(organization).flatMap(({ settings }) => settings.map(({ key }) => key));
    expect([...grouped].sort()).toEqual([...SettingKey.options].sort());
  });

  it('enters a time in the largest unit that fits, and sends seconds', () => {
    const setting = find(organization, 'session.maxLifetimeSeconds');
    const draft = draftOf(setting);
    expect(draft.value).toMatchObject({ text: '7', factor: 86_400 });
    const value = { type: 'number', unlimited: false, text: '36', factor: 3_600 } as const;
    expect(changeOf(setting, { ...draft, value }).change).toEqual({ key: setting.key, value: 129_600 });
  });

  it('enters a size in megabytes, and sends whole bytes', () => {
    const setting = find(organization, 'chat.images.maxBytes');
    const draft = { ...draftOf(setting), own: true };
    expect(draft.value).toMatchObject({ text: '5' });
    const value = { type: 'number', unlimited: false, text: '2.3', factor: 1_048_576 } as const;
    expect(changeOf(setting, { ...draft, value }).change).toEqual({ key: setting.key, value: 2_411_725 });
    const { problems } = changeOf(setting, { ...draft, value: { ...value, text: '11' } });
    expect(Object.values(problems)).toEqual(['Enter a number from 1 KB to 10 MB.']);
  });

  it('reads prices in dollars, and names the model that is there twice', () => {
    const setting = find(organization, 'usage.modelPrices');
    const draft = { ...draftOf(setting), own: true };
    const row = { id: 0, model: 'GPT-7', input: '0.1', cacheRead: '', cacheWrite: '', output: '2.50' };
    const empty = { id: 1, model: ' ', input: '', cacheRead: '', cacheWrite: '', output: '' };
    const read = (...rows: (typeof row)[]) =>
      changeOf(setting, { ...draft, value: { type: 'prices', rows } });
    expect(read(row, empty).change?.value).toEqual({
      'GPT-7': { input: 100_000, cacheRead: null, cacheWrite: null, output: 2_500_000 },
    });
    expect(read(row, { ...row, id: 1, model: 'gpt-7' }).problems.value).toBe('gpt-7 is there twice.');
    for (const change of [{ input: '' }, { output: '-1' }, { cacheRead: 'x' }, { model: 'a b' }]) {
      expect(read({ ...row, ...change }).problems.value).toMatch(/^Each model needs/);
    }
  });

  it('chooses a model, or none, and takes others by name', () => {
    const setting = find(organization, 'model.codex.default');
    const draft = { ...draftOf(setting), own: true };
    const changed = (id: string) => changeOf(setting, { ...draft, value: { type: 'model', id } });
    expect(changed(' gpt-7 ').change).toEqual({ key: setting.key, value: 'gpt-7' });
    expect(changed('').change).toEqual({ key: setting.key, value: null });
    expect(changed('--help').problems.value).toMatch(/^Enter the name of a model/);

    const effort = find(organization, 'model.codex.effort');
    const nothing = { ...draftOf(effort), own: true, value: { type: 'choice', option: '' } as const };
    expect(changeOf(effort, nothing).change).toEqual({ key: effort.key, value: null });
  });

  it('names the range when a number is missing or outside it', () => {
    const setting = find(organization, 'invitation.lifetimeDays');
    const draft = { ...draftOf(setting), own: true };
    for (const text of ['', 'soon', '0', '1.5', '100000']) {
      const value = { type: 'number', unlimited: false, text, factor: 1 } as const;
      const { change, problems } = changeOf(setting, { ...draft, value });
      expect(change).toBeNull();
      expect(problems.value).toMatch(/^Enter a number from 1 day to \d+ days\.$/);
    }
  });

  it('reads ports from a text', () => {
    const setting = find(organization, 'access.allowedPorts');
    const draft = { ...draftOf(setting), own: true };
    const typed = (text: string) => changeOf(setting, { ...draft, value: { type: 'ports', text } });
    expect(typed('3000, 8000-8999').change).toEqual({ key: setting.key, value: ['3000', '8000-8999'] });
    expect(typed('').change).toEqual({ key: setting.key, value: [] });
    expect(typed('http').problems.value).toMatch(/^Enter ports from 1 to 65535/);
    expect(formatValue(setting, ['3000', '8000-8999'], names)).toBe('3000, 8000-8999');
    expect(formatValue(setting, [], names)).toBe('None');
  });

  it('reads owners of repositories, where none means all', () => {
    const setting = find(organization, 'git.allowedOwners');
    const draft = { ...draftOf(setting), own: true };
    const typed = (text: string) => changeOf(setting, { ...draft, value: { type: 'owners', text } });
    expect(typed('github/acme, github/globex').change).toEqual({
      key: setting.key,
      value: ['github/acme', 'github/globex'],
    });
    expect(typed('acme').problems.value).toMatch(/for example github\/acme/);
    expect(formatValue(setting, [], names)).toBe('All of them');
    expect(formatValue(setting, ['github/acme'], names)).toBe('github/acme');
  });

  it('reads texts of a form, where nothing means not set', () => {
    const typed = (key: 'git.branchPattern' | 'git.commitEmail', text: string) => {
      const setting = find(organization, key);
      return changeOf(setting, { ...draftOf(setting), own: true, value: { type: 'text', text } });
    };
    expect(typed('git.branchPattern', ' agents/{id} ').change?.value).toBe('agents/{id}');
    expect(typed('git.branchPattern', 'main').problems.value).toMatch(/with \{id\} in it/);
    expect(typed('git.commitEmail', '').change?.value).toBeNull();
    expect(typed('git.commitEmail', 'nobody').problems.value).toBe('Enter an email address.');
    const pattern = find(organization, 'git.branchPattern');
    expect(formatValue(pattern, 'agents/{id}', names)).toBe('agents/{id}');
    expect(formatValue(find(organization, 'git.commitName'), null, names)).toBe('Not set');
  });

  it('sends no limit as null, and leaves out what stays the same', () => {
    const setting = find(organization, 'budget.monthlyMachineHours');
    const draft = draftOf(setting);
    const value = { type: 'number', unlimited: true, text: '400', factor: 1 } as const;
    expect(changeOf(setting, { ...draft, value }).change).toEqual({ key: setting.key, value: null });
    expect(changeOf(setting, { ...draft, locked: true }).change).toEqual({ key: setting.key, locked: true });
  });

  it('reads money in dollars, and keeps millionths', () => {
    const setting = find(organization, 'budget.monthlyCostMicros');
    const draft = draftOf(setting);
    expect(draft.value).toMatchObject({ type: 'number', unlimited: false, text: '100' });
    const typed = (text: string) => ({ ...draft.value, text }) as typeof draft.value;
    // Not exact as a binary fraction.
    expect(changeOf(setting, { ...draft, value: typed('1.1') }).change).toEqual({
      ...{ key: setting.key, value: 1_100_000 },
    });
    expect(changeOf(setting, { ...draft, value: typed('-1') }).problems.value).toBe(
      'Enter a number from $0.00 to $1,000,000.00.',
    );
    // Without a limit until now, the amount is still in dollars.
    const none = draftOf({ ...setting, own: null, effective: { ...setting.effective, value: null } });
    expect(none.value).toMatchObject({ unlimited: true, text: '', factor: 1_000_000 });
    expect(formatValue(setting, 12_500_000, names)).toBe('$12.50');
  });

  it('goes back to the inherited value, and removes a cap', () => {
    const setting = find(organization, 'session.maxLifetimeSeconds');
    const draft = { ...draftOf(setting), own: false, capped: false };
    expect(changeOf(setting, draft).change).toEqual({ key: setting.key, clear: true, cap: null });
  });

  it('sends rates in millionths, only for the profiles that have one', () => {
    const setting = find(organization, 'usage.hourlyRateMicros');
    const draft = draftOf(setting);
    expect(draft.value).toEqual({ type: 'rates', texts: { [PROFILE_IDS.team]: '0.12' } });
    const texts = { [PROFILE_IDS.team]: '0.35', [PROFILE_IDS.local]: ' ' };
    expect(changeOf(setting, { ...draft, value: { type: 'rates', texts } }).change).toEqual({
      key: setting.key,
      value: { [PROFILE_IDS.team]: 350_000 },
    });
    const wrong = { type: 'rates', texts: { [PROFILE_IDS.team]: '-1' } } as const;
    expect(changeOf(setting, { ...draft, value: wrong }).problems.value).toMatch(/0 or more/);
  });

  it('needs at least one choice for a limit', () => {
    const setting = find(organization, 'tools.builtinEffect');
    const draft = { ...draftOf(setting), capChoices: [] };
    expect(changeOf(setting, draft).problems).toEqual({ cap: 'Leave at least one choice.' });
  });
});

describe('what stops a change', () => {
  it('is the scope, a lock above, or nothing', () => {
    expect(whyFixed(find(organization, 'api.maxTokenLifetimeDays'), 'organization')).toBe(
      'Locked by the platform. It can only be changed there.',
    );
    expect(whyFixed(find(project, 'budget.monthlyMachineHours'), 'project')).toBe(
      'Can only be set for the platform and organizations.',
    );
    expect(whyFixed(find(organization, 'session.idleTimeoutSeconds'), 'organization')).toBeNull();
  });

  it('is not the default of the platform on the platform itself', () => {
    const setting = find(platform, 'harness.enabled');
    expect(setting.inherited.cap).toEqual([]);
    expect(boundAt(setting, 'platform')).toBeUndefined();
    expect(boundAt(find(organization, 'harness.enabled'), 'organization')).toHaveLength(3);
  });

  it('is explained without the technical name, next to the field it is about', () => {
    const setting = find(project, 'session.maxLifetimeSeconds');
    const { key } = setting;
    const refusal = {
      key,
      reason: 'over_cap',
      message: 'x',
      causedBy: 'organization',
      cap: 604_800,
    } as const;
    expect(describeRejection(refusal, setting, names)).toBe('The organization allows at most 7 days.');
    expect(
      describeRejection({ key, reason: 'invalid_value', message: `${key}: too small` }, setting, names),
    ).toBe('Too small.');
    expect(rejectedField({ key, value: 1 }, refusal)).toBe('value');
    expect(rejectedField({ key, cap: 1 }, refusal)).toBe('cap');
    expect(rejectedField({ key, cap: 1, value: 1 }, refusal)).toBeNull();
    expect(rejectedField({ key, value: 1 }, { ...refusal, reason: 'locked' })).toBeNull();
  });
});

describe('values in words', () => {
  it('come from the type and the unit', () => {
    const words = (key: SettingKey, value: unknown) => formatValue(find(organization, key), value, names);
    expect(words('session.idleTimeoutSeconds', 5_400)).toBe('90 minutes');
    expect(words('budget.monthlyMachineHours', 1)).toBe('1 hour');
    expect(words('budget.monthlyMachineHours', null)).toBe('No limit');
    expect(words('restore.budgetChars', 100_000)).toBe('100,000 characters');
    expect(words('chat.images.maxBytes', 5_242_880)).toBe('5 MB');
    expect(words('chat.images.maxBytes', 1_024)).toBe('1 KB');
    expect(words('chat.images.maxPerMessage', 1)).toBe('1 image');
    expect(words('connector.allowPersonal', false)).toBe('Off');
    expect(words('provider.defaultProfileId', null)).toBe('Nothing chosen');
    expect(words('provider.defaultProfileId', PROFILE_IDS.team)).toBe('team-eu');
    expect(words('provider.allowedProfileIds', [])).toBe('Every enabled one');
    expect(words('provider.allowedProfileIds', [PROFILE_IDS.team])).toBe('team-eu');
    expect(words('harness.enabled', [])).toBe('None');
    expect(words('model.codex.default', null)).toBe('Decided by the harness');
    expect(words('model.codex.default', 'gpt-6-luna')).toBe('GPT-6 Luna');
    expect(words('model.codex.effort', 'xhigh')).toBe('Extra high');
    expect(words('model.codex.allowed', [])).toBe('All of them');
    expect(words('model.codex.allowed', ['gpt-6-luna', 'gpt-7'])).toBe('GPT-6 Luna, gpt-7');
    expect(words('usage.hourlyRateMicros', { [PROFILE_IDS.team]: 350_000 })).toBe('team-eu: 0.35 per hour');
  });

  it('name the value, the lock and the cap of an entry, and what differs after a change', () => {
    const setting = find(organization, 'session.idleTimeoutSeconds');
    expect(formatEntry(setting, { value: 900, locked: true, cap: 3_600 }, names)).toBe(
      '15 minutes, limit below: at most 1 hour, locked',
    );
    const before = { value: 900, source: 'platform', capped: false } as const;
    const after = { value: 600, source: 'organization', capped: false, lockedBy: 'organization' } as const;
    expect(describeChange(setting, before, after, names)).toEqual([
      '15 minutes → 10 minutes',
      'Locked by the organization',
    ]);
    expect(describeChange(setting, before, { ...before, source: 'organization' }, names)).toEqual([
      'Stays 15 minutes, now set by the organization',
    ]);
  });
});
