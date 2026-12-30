import {
  type ModelPrice,
  SETTING_VALUES,
  type SettingCap,
  type SettingChange,
  type SettingDescriptor,
  type SettingKey,
  type SettingRejection,
  type SettingView,
} from '@yoke/contracts';
import { formatNumber } from './setting-text.ts';

/** Seconds are entered in the unit that fits. */
export const TIME_UNITS = [
  ['days', 86_400],
  ['hours', 3_600],
  ['minutes', 60],
  ['seconds', 1],
] as const;

const MICROS = 1_000_000;
/** Sizes are entered in this. */
const MEGABYTE = 1024 * 1024;

export interface NumberDraft {
  text: string;
  /** How many of the setting's own unit one of the entered unit is. */
  factor: number;
}
export type ValueDraft =
  | ({ type: 'number'; unlimited: boolean } & NumberDraft)
  | { type: 'boolean'; on: boolean }
  /** Empty: nothing is chosen. */
  | { type: 'choice'; option: string }
  /** Empty: nothing is chosen. */
  | { type: 'model'; id: string }
  /** Empty: nothing is set. */
  | { type: 'text'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'ports'; text: string }
  /** Owners of repositories. Empty: all of them. */
  | { type: 'owners'; text: string }
  | { type: 'rates'; texts: Record<string, string> }
  | { type: 'prices'; rows: PriceDraft[] };

/** US dollars for a million tokens, as entered. */
export interface PriceDraft {
  /** Tells rows apart, because the name of the model is entered too. */
  id: number;
  model: string;
  input: string;
  cacheRead: string;
  cacheWrite: string;
  output: string;
}

/** What the form of one setting holds, whatever its type. */
export interface SettingDraft {
  /** False: this scope has no value of its own and inherits. */
  own: boolean;
  value: ValueDraft;
  locked: boolean;
  capped: boolean;
  capNumber: NumberDraft;
  capChoices: string[];
}

function numberDraft({ unit }: Pick<SettingDescriptor, 'unit'>, value: number | null): NumberDraft {
  // Entered in dollars.
  if (unit === 'micros') return { text: value === null ? '' : String(value / MICROS), factor: MICROS };
  if (value === null) return { text: '', factor: 1 };
  if (unit === 'bytes') return { text: String(value / MEGABYTE), factor: MEGABYTE };
  if (unit !== 'seconds') return { text: String(value), factor: 1 };
  const factor = TIME_UNITS.find(([, size]) => value % size === 0)?.[1] ?? 1;
  return { text: String(value / factor), factor };
}

export const MODEL_PROBLEM = 'Enter the name of a model without spaces: letters, digits and . _ : / @ [ ] -';

const NOT_POSSIBLE = 'This value is not possible.';
const TEXT_PROBLEMS: Partial<Record<SettingKey, string>> = {
  'git.branchPattern':
    'Enter the name of a branch with {id} in it, for example yoke/{id}-{title}. {title} is optional.',
  'git.commitName': 'Enter a name in one line, without < and >.',
  'git.commitEmail': 'Enter an email address.',
};

function valueDraft(setting: SettingDescriptor, value: unknown): ValueDraft {
  switch (setting.type) {
    case 'number': {
      const amount = typeof value === 'number' ? value : null;
      return { type: 'number', unlimited: value === null, ...numberDraft(setting, amount) };
    }
    case 'boolean':
      return { type: 'boolean', on: value === true };
    case 'choice':
      return { type: 'choice', option: typeof value === 'string' ? value : '' };
    case 'model':
      return { type: 'model', id: typeof value === 'string' ? value : '' };
    case 'text':
      return { type: 'text', text: typeof value === 'string' ? value : '' };
    case 'list':
      if (setting.unit === 'ports') {
        return { type: 'ports', text: Array.isArray(value) ? value.join(', ') : '' };
      }
      if (setting.unit === 'git_owners') {
        return { type: 'owners', text: Array.isArray(value) ? value.join(', ') : '' };
      }
      return { type: 'list', items: Array.isArray(value) ? (value as string[]) : [] };
    case 'rates': {
      const rates = Object.entries((value ?? {}) as Record<string, number>);
      return { type: 'rates', texts: Object.fromEntries(rates.map(([id, r]) => [id, String(r / MICROS)])) };
    }
    case 'prices': {
      const dollars = (micros: number | null) => (micros === null ? '' : String(micros / MICROS));
      const rows = Object.entries((value ?? {}) as Record<string, ModelPrice>).map(([model, price], id) => ({
        id,
        model,
        input: dollars(price.input),
        cacheRead: dollars(price.cacheRead),
        cacheWrite: dollars(price.cacheWrite),
        output: dollars(price.output),
      }));
      return { type: 'prices', rows };
    }
  }
}

export function draftOf(setting: SettingView): SettingDraft {
  const { own, effective, options } = setting;
  const { value, cap, locked = false } = own ?? {};
  return {
    own: value !== undefined,
    value: valueDraft(setting, value === undefined ? effective.value : value),
    locked,
    capped: cap !== undefined,
    capNumber: numberDraft(
      setting,
      typeof cap === 'number' ? cap : typeof effective.value === 'number' ? effective.value : null,
    ),
    capChoices: Array.isArray(cap) ? cap : [...(options ?? [])],
  };
}

type Parsed<T> = { ok: true; value: T } | { ok: false; problem: string };

function amountOf({ text, factor }: NumberDraft): number {
  if (text.trim() === '') return NaN;
  const amount = Number(text) * factor;
  // 1.1 dollars are not exactly 1,100,000 millionths in binary, and not every fraction of a megabyte
  // is a whole number of bytes.
  return factor === MICROS || factor === MEGABYTE ? Math.round(amount) : amount;
}

function rangeProblem(setting: SettingDescriptor): string {
  const { minimum, maximum } = setting;
  if (minimum === null || maximum === null) return 'Enter a number.';
  return `Enter a number from ${formatNumber(setting, minimum)} to ${formatNumber(setting, maximum)}.`;
}

const PRICE_PROBLEM =
  'Each model needs a name without spaces, and amounts of 0 or more for input and output, for example 2.50.';

/** Rows without any text are left out: somebody added one and did not need it. */
function readPrices(rows: readonly PriceDraft[]): Parsed<unknown> {
  const filled = rows.filter(({ model, input, cacheRead, cacheWrite, output }) =>
    [model, input, cacheRead, cacheWrite, output].some((text) => text.trim() !== ''),
  );
  const names = filled.map(({ model }) => model.trim().toLowerCase());
  const twice = filled.find((_, index) => names.indexOf(names[index] ?? '') !== index);
  if (twice)
    return { ok: false, problem: `${twice.model.trim() || 'A model without a name'} is there twice.` };
  const micros = (text: string) => (text.trim() === '' ? NaN : Math.round(Number(text) * MICROS));
  const optional = (text: string) => (text.trim() === '' ? null : micros(text));
  const value = Object.fromEntries(
    filled.map(({ model, input, cacheRead, cacheWrite, output }) => [
      model.trim(),
      {
        input: micros(input),
        cacheRead: optional(cacheRead),
        cacheWrite: optional(cacheWrite),
        output: micros(output),
      },
    ]),
  );
  return SETTING_VALUES['usage.modelPrices'].safeParse(value).success
    ? { ok: true, value }
    : { ok: false, problem: PRICE_PROBLEM };
}

function readValue(setting: SettingDescriptor, draft: ValueDraft): Parsed<unknown> {
  if (draft.type === 'prices') return readPrices(draft.rows);
  const value = {
    number: () => (draft.type === 'number' ? (draft.unlimited ? null : amountOf(draft)) : undefined),
    boolean: () => (draft.type === 'boolean' ? draft.on : undefined),
    choice: () => (draft.type === 'choice' ? draft.option || null : undefined),
    model: () => (draft.type === 'model' ? draft.id.trim() || null : undefined),
    text: () => (draft.type === 'text' ? draft.text.trim() || null : undefined),
    list: () => (draft.type === 'list' ? draft.items : undefined),
    ports: () => (draft.type === 'ports' ? draft.text.split(/[\s,]+/).filter(Boolean) : undefined),
    owners: () => (draft.type === 'owners' ? draft.text.split(/[\s,]+/).filter(Boolean) : undefined),
    rates: () =>
      draft.type === 'rates'
        ? Object.fromEntries(
            Object.entries(draft.texts)
              .filter(([, text]) => text.trim() !== '')
              .map(([id, text]) => [id, Math.round(Number(text) * MICROS)]),
          )
        : undefined,
  }[draft.type]();
  // The same schema that the API uses.
  if (SETTING_VALUES[setting.key].safeParse(value).success) return { ok: true, value };
  if (draft.type === 'number') return { ok: false, problem: rangeProblem(setting) };
  if (draft.type === 'ports') {
    return { ok: false, problem: 'Enter ports from 1 to 65535, for example 3000, 8000-8999.' };
  }
  if (draft.type === 'owners') {
    return { ok: false, problem: 'Enter owners with their host, for example github/acme.' };
  }
  if (draft.type === 'text') return { ok: false, problem: TEXT_PROBLEMS[setting.key] ?? NOT_POSSIBLE };
  if (draft.type === 'rates') return { ok: false, problem: 'Enter amounts of 0 or more, for example 0.35.' };
  if (draft.type === 'model' || setting.unit === 'models') return { ok: false, problem: MODEL_PROBLEM };
  return { ok: false, problem: NOT_POSSIBLE };
}

function readCap(setting: SettingDescriptor, draft: SettingDraft): Parsed<SettingCap> {
  if (setting.capKind === 'choices') {
    return draft.capChoices.length > 0
      ? { ok: true, value: (setting.options ?? []).filter((option) => draft.capChoices.includes(option)) }
      : { ok: false, problem: 'Leave at least one choice.' };
  }
  const amount = amountOf(draft.capNumber);
  return SETTING_VALUES[setting.key].safeParse(amount).success
    ? { ok: true, value: amount }
    : { ok: false, problem: rangeProblem(setting) };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export interface DraftProblems {
  value?: string;
  cap?: string;
}

/** Only what differs from what the scope says now. A null change means that nothing does. */
export function changeOf(
  setting: SettingView,
  draft: SettingDraft,
): { change: SettingChange | null; problems: DraftProblems } {
  const { key, own } = setting;
  const problems: DraftProblems = {};
  const change: SettingChange = { key };

  if (draft.own) {
    const value = readValue(setting, draft.value);
    if (!value.ok) problems.value = value.problem;
    else if (own?.value === undefined || !same(own.value, value.value)) change.value = value.value;
  } else if (own?.value !== undefined) change.clear = true;

  if (draft.locked !== (own?.locked ?? false)) change.locked = draft.locked;

  if (draft.capped) {
    const cap = readCap(setting, draft);
    if (!cap.ok) problems.cap = cap.problem;
    else if (!same(own?.cap, cap.value)) change.cap = cap.value;
  } else if (own?.cap !== undefined) change.cap = null;

  const broken = problems.value !== undefined || problems.cap !== undefined;
  return { change: broken || Object.keys(change).length === 1 ? null : change, problems };
}

/** The field that a refusal is about, or null when it is not clear. */
export function rejectedField(
  change: SettingChange,
  { reason }: SettingRejection,
): keyof DraftProblems | null {
  if (reason !== 'over_cap' && reason !== 'invalid_value') return null;
  const hasCap = change.cap !== undefined && change.cap !== null;
  if (change.value !== undefined) return hasCap ? null : 'value';
  return hasCap ? 'cap' : null;
}
