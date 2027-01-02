import type {
  ModelPrice,
  HarnessKind,
  ResolvedSetting,
  SettingCap,
  SettingDescriptor,
  SettingEntry,
  SettingKey,
  SettingRejection,
  SettingScope,
  SettingTiming,
  SettingView,
} from '@yoke/contracts';
import type { ReactNode } from 'react';
import { formatBytes, formatDuration, sentence, shortId } from '../../lib/format.ts';
import { EFFECT_NAMES } from '../connectors/connectors.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { EFFORT_NAMES } from '../models/models.ts';
import { MODE_NAMES } from '../models/modes.ts';
import { formatUsd } from '../usage/amounts.ts';

/** The names behind the ids that a setting can hold. */
export interface Names {
  profiles: ReadonlyMap<string, string>;
  /** What tells somebody which profile to choose. */
  aboutProfiles: ReadonlyMap<string, ReactNode>;
  /** The models that each harness lists. */
  models: ReadonlyMap<HarnessKind, ReadonlyMap<string, string>>;
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();
type AboutIds = Pick<SettingDescriptor, 'harness'>;
/** What a setting can name: the models of its harness, or else provider profiles. */
export const namesFor = ({ harness }: AboutIds, { profiles, models }: Names) =>
  harness === null ? profiles : (models.get(harness) ?? NO_NAMES);

/** Every word a setting can offer. One that is not here is shown as it is. */
const OPTION_NAMES: Record<string, string> = {
  ...HARNESS_NAMES,
  ...EFFECT_NAMES,
  ...EFFORT_NAMES,
  ...MODE_NAMES,
  github: 'GitHub',
  gitlab: 'GitLab',
  drive: 'Use it',
  watch_first: 'Watch first',
  watch_only: 'Only watch',
  written: 'Written here',
  upload: 'Upload',
  as_set: 'As each connection says',
  continue: 'Start without it',
  refuse: 'Do not start',
  ignore: 'Ignore them',
  offer: 'Offer them in the session',
  use: 'Use them without asking',
  git: 'Repository',
  turn: 'Only in turns',
  machine: 'On the whole machine',
  selected: 'Only the chosen ones',
  account: 'All that the git account reaches',
  vault: 'HashiCorp Vault',
  aws_role: 'AWS role',
  aws_sso: 'AWS Identity Center',
  vpn_wireguard: 'Private network',
};
export const optionName = (setting: AboutIds, option: string, names: Names) =>
  namesFor(setting, names).get(option) ??
  OPTION_NAMES[option] ??
  // Somebody can name a model that is not listed.
  (setting.harness === null ? `Unknown (${shortId(option)})` : option);

const WHOSE: Record<SettingScope, string> = {
  platform: 'the platform',
  organization: 'the organization',
  project: 'the project',
  user: 'the user',
  session: 'the session',
};
export const whose = (scope: SettingScope) => WHOSE[scope];

const PLURALS: Record<SettingScope, string> = {
  platform: 'the platform',
  organization: 'organizations',
  project: 'projects',
  user: 'users',
  session: 'sessions',
};
const words = new Intl.ListFormat('en', { type: 'conjunction' });

/** The scopes that a lock or a cap of `scope` binds. Empty when there is nothing below. */
export const scopesBelow = ({ scopes }: Pick<SettingDescriptor, 'scopes'>, scope: SettingScope) =>
  scopes.slice(scopes.indexOf(scope) + 1);
export const listScopes = (scopes: readonly SettingScope[]) => words.format(scopes.map((s) => PLURALS[s]));

const number = new Intl.NumberFormat('en', { maximumFractionDigits: 6 });
const counted = (count: number, unit: string) => `${number.format(count)} ${unit}${count === 1 ? '' : 's'}`;

export function formatNumber({ unit }: Pick<SettingDescriptor, 'unit'>, value: number): string {
  if (unit === 'seconds') return formatDuration(value);
  if (unit === 'hours') return counted(value, 'hour');
  if (unit === 'days') return counted(value, 'day');
  if (unit === 'sessions') return counted(value, 'session');
  if (unit === 'images') return counted(value, 'image');
  if (unit === 'bytes') return formatBytes(value);
  if (unit === 'characters') return counted(value, 'character');
  if (unit === 'micros') return formatUsd(value);
  if (unit === 'micros_per_million_tokens') return `$${number.format(value / 1_000_000)}`;
  if (unit === 'micros_per_hour') return `${number.format(value / 1_000_000)} per hour`;
  return number.format(value);
}

const list = (setting: AboutIds, options: readonly string[], names: Names) =>
  options.map((option) => optionName(setting, option, names)).join(', ');

/** Null in a setting that is not a number. */
export const nothingChosen = ({ harness }: AboutIds) =>
  harness === null ? 'Nothing chosen' : 'Decided by the harness';

type Prices = Record<string, ModelPrice>;

function priceText({ input, cacheRead, cacheWrite, output }: ModelPrice): string {
  const dollars = (micros: number) => formatNumber({ unit: 'micros_per_million_tokens' }, micros);
  return [
    `${dollars(input)} in`,
    ...(cacheRead === null ? [] : [`${dollars(cacheRead)} from cache`]),
    ...(cacheWrite === null ? [] : [`${dollars(cacheWrite)} to cache`]),
    `${dollars(output)} out`,
  ].join(', ');
}

/** One line for each model whose price is another one. */
function priceChanges(before: Prices, after: Prices): string[] {
  const models = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return models.flatMap((model) => {
    const from = before[model];
    const to = after[model];
    if (from === undefined) return to === undefined ? [] : [`${model}: ${priceText(to)} (new)`];
    if (to === undefined) return [`${model}: no price any more`];
    return priceText(from) === priceText(to) ? [] : [`${model}: ${priceText(from)} → ${priceText(to)}`];
  });
}

/** Any value of any setting in words, from what the registry says about it. */
export function formatValue(
  setting: Pick<SettingDescriptor, 'type' | 'unit' | 'options' | 'harness'>,
  value: unknown,
  names: Names,
): string {
  if (value === null && setting.type === 'text') return 'Not set';
  if (value === null) return setting.type === 'number' ? 'No limit' : nothingChosen(setting);
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (typeof value === 'number') return formatNumber(setting, value);
  if (typeof value === 'string' && setting.type === 'text') return value;
  if (typeof value === 'string') return optionName(setting, value, names);
  if (Array.isArray(value)) {
    // Ports and owners are their own names.
    if (setting.unit === 'ports') return value.length > 0 ? value.join(', ') : 'None';
    if (setting.unit === 'git_owners') return value.length > 0 ? value.join(', ') : 'All of them';
    if (value.length > 0) return list(setting, value as string[], names);
    // Only a list of ids has no options, and there an empty one restricts nothing.
    if (setting.unit === 'models') return 'All of them';
    return setting.options === null ? 'Every enabled one' : 'None';
  }
  if (setting.type === 'prices') {
    const models = Object.keys(value ?? {}).length;
    // Too long to be a line. The editor has all of it.
    return models === 0 ? 'None' : counted(models, 'model');
  }
  const rates = Object.entries((value ?? {}) as Record<string, number>);
  if (rates.length === 0) return 'None';
  return rates
    .map(([id, rate]) => `${optionName(setting, id, names)}: ${formatNumber(setting, rate)}`)
    .join(', ');
}

/** What a cap leaves, for example "at most 7 days". */
export function formatCap(
  setting: Pick<SettingDescriptor, 'unit' | 'harness'>,
  cap: SettingCap,
  names: Names,
): string {
  if (cap === false) return 'only “Off”';
  if (typeof cap === 'number') return `at most ${formatNumber(setting, cap)}`;
  if (cap.length === 0) return 'nothing';
  return `only ${setting.unit === 'ports' || setting.unit === 'git_owners' ? cap.join(', ') : list(setting, cap, names)}`;
}

/** What a scope says about a setting, in a line of the history. */
export function formatEntry(setting: SettingDescriptor, entry: SettingEntry | null, names: Names): string {
  if (entry === null) return 'Inherited';
  const { value, locked, cap } = entry;
  return [
    value === undefined ? 'Inherited' : formatValue(setting, value, names),
    ...(cap === undefined ? [] : [`limit below: ${formatCap(setting, cap, names)}`]),
    ...(locked ? ['locked'] : []),
  ].join(', ');
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What is different after a change, one line for the value, the lock and the cap. */
export function describeChange(
  setting: SettingDescriptor,
  before: ResolvedSetting,
  after: ResolvedSetting,
  names: Names,
): string[] {
  const lines: string[] = [];
  const from = formatValue(setting, before.value, names);
  const to = formatValue(setting, after.value, names);
  const prices = setting.type === 'prices' ? priceChanges(before.value as Prices, after.value as Prices) : [];
  if (prices.length > 0) lines.push(...prices);
  else if (from !== to) lines.push(`${from} → ${to}`);
  else if (before.source !== after.source) lines.push(`Stays ${to}, now set by ${whose(after.source)}`);
  if (before.lockedBy !== after.lockedBy) {
    lines.push(after.lockedBy ? `Locked by ${whose(after.lockedBy)}` : 'No longer locked');
  }
  // Where each scope can only take away, the cap says the same as the value.
  if (!setting.narrows && !same(before.cap, after.cap)) {
    lines.push(
      after.cap === undefined
        ? 'No limit for the scopes below'
        : `Below: ${formatCap(setting, after.cap, names)}`,
    );
  }
  return lines;
}

export const TIMINGS: Record<SettingTiming, string> = {
  new_sessions: 'Sessions keep the value they were created with. New ones get this.',
  new_sessions_and_turns: 'Applies to new sessions and to the next turn of every session.',
  new_sessions_and_machines: 'Applies to new sessions, and when a session needs another machine.',
  next_action: 'Applies from the next time it is used.',
};

/** Why a change is refused, without the technical name of the setting where we have better words. */
export function describeRejection(
  { reason, causedBy, cap, message }: SettingRejection,
  setting: SettingDescriptor,
  names: Names,
): string {
  if (causedBy && reason === 'locked') return `${setting.title} is locked by ${whose(causedBy)}.`;
  if (causedBy && reason === 'over_cap' && cap !== undefined) {
    return `${sentence(whose(causedBy)).slice(0, -1)} allows ${formatCap(setting, cap, names)}.`;
  }
  return sentence(message.replace(`${setting.key}: `, ''));
}

/** Why somebody who may change settings here cannot change this one, or null. */
export function whyFixed(setting: SettingView, scope: SettingScope): string | null {
  const { scopes, inherited } = setting;
  if (!scopes.includes(scope)) return `Can only be set for ${listScopes(scopes)}.`;
  return inherited.lockedBy ? `Locked by ${whose(inherited.lockedBy)}. It can only be changed there.` : null;
}

/** The bound that the scopes above set. The platform has none above it. */
export const boundAt = (
  { inherited }: Pick<SettingView, 'inherited'>,
  scope: SettingScope,
): SettingCap | undefined => (scope === 'platform' ? undefined : inherited.cap);

/** The part of the name before the dot. A new area does not compile without a group. */
type Area = SettingKey extends infer Key ? (Key extends `${infer Name}.${string}` ? Name : never) : never;
const GROUP_OF: Record<Area, string> = {
  session: 'Sessions',
  tools: 'Sessions',
  restore: 'Sessions',
  chat: 'Sessions',
  workspace: 'Files and artifacts',
  harness: 'Harnesses and providers',
  provider: 'Harnesses and providers',
  model: 'Models',
  connector: 'Connectors',
  skill: 'Skills',
  plugin: 'Plugins',
  connections: 'Connections',
  secrets: 'Connections',
  git: 'Repositories',
  quota: 'Quotas and budget',
  budget: 'Quotas and budget',
  usage: 'Quotas and budget',
  access: 'Access',
  api: 'Access',
  invitation: 'Access',
};

export function groupSettings(
  settings: readonly SettingView[],
): { title: string; settings: SettingView[] }[] {
  const titles = [...new Set(Object.values(GROUP_OF))];
  const groupOf = ({ key }: SettingView) => GROUP_OF[key.split('.')[0] as Area];
  return titles
    .map((title) => ({ title, settings: settings.filter((setting) => groupOf(setting) === title) }))
    .filter((group) => group.settings.length > 0);
}
