import {
  type SettingCap,
  type SettingEntry,
  SettingKey,
  SettingScope,
  SETTING_VALUES,
  type SettingValues,
} from '@yoke/contracts';
import { arbitraryOf, fc, runs } from '@yoke/contracts/testing';
import { describe, expect, it } from 'vitest';
import { isWithin, resolveSettings, type SettingLayer, SETTINGS, validateChange } from './settings.ts';

const isList = (key: SettingKey) => SETTINGS[key].type === 'list';

/** Values of one setting. Lists share their items, because two that have nothing in common say little. */
const valuesOf = (key: SettingKey): fc.Arbitrary<fc.Arbitrary<unknown>> => {
  const values: fc.Arbitrary<unknown> = arbitraryOf(SETTING_VALUES[key]);
  return isList(key) ? values.map((items) => fc.subarray(items as string[])) : fc.constant(values);
};

/** What `validateChange` lets somebody set as a cap. */
const capsOf = (key: SettingKey, values: fc.Arbitrary<unknown>): fc.Arbitrary<SettingCap> | null => {
  const { capKind, options = [] } = SETTINGS[key];
  if (capKind === 'max') return values.filter((value) => typeof value === 'number');
  return capKind === 'choices' ? fc.subarray([...options], { minLength: 1 }) : null;
};

const entriesOf = (key: SettingKey, values: fc.Arbitrary<unknown>): fc.Arbitrary<SettingEntry> => {
  const caps = capsOf(key, values);
  return fc.record(
    {
      value: values,
      locked: SETTINGS[key].lockable ? fc.boolean() : fc.constant(false),
      ...(caps && { cap: caps }),
    },
    { requiredKeys: ['locked'] },
  );
};

interface Case {
  key: SettingKey;
  /** From the platform down. They were set at any time, so one does not have to fit those above it. */
  layers: SettingLayer[];
  value: unknown;
}
const cases = (keys: readonly SettingKey[] = SettingKey.options): fc.Arbitrary<Case> =>
  fc.constantFrom(...keys).chain((key) =>
    valuesOf(key).chain((values) =>
      fc.record({
        key: fc.constant(key),
        layers: fc
          .tuple(...SETTINGS[key].scopes.map(() => fc.option(entriesOf(key, values), { nil: undefined })))
          .map((entries) =>
            entries.flatMap((entry, index): SettingLayer[] => {
              const scope = SETTINGS[key].scopes[index];
              return entry && scope ? [{ scope, entries: { [key]: entry } }] : [];
            }),
          ),
        value: values,
      }),
    ),
  );

const rank = (scope: SettingScope) => SettingScope.options.indexOf(scope);
const capped = SettingKey.options.filter((key) => SETTINGS[key].capKind !== null);
const narrowing = SettingKey.options.filter((key) => SETTINGS[key].narrows);

describe('whatever the scopes say about a setting', () => {
  it('the order in which they are read does not matter', () => {
    fc.assert(
      fc.property(
        cases().chain((one) =>
          fc.tuple(fc.constant(one), fc.shuffledSubarray(one.layers, { minLength: one.layers.length })),
        ),
        ([{ key, layers }, shuffled]) => {
          expect(resolveSettings(shuffled)[key]).toEqual(resolveSettings(layers)[key]);
        },
      ),
    );
  });

  it('what applies is a value that the setting can have', () => {
    fc.assert(
      fc.property(cases(), ({ key, layers }) => {
        expect(SETTING_VALUES[key].safeParse(resolveSettings(layers)[key].value).error).toBeUndefined();
      }),
      runs(5),
    );
  });

  it('nothing below a lock changes anything', () => {
    fc.assert(
      fc.property(cases(), ({ key, layers }) => {
        const lock = layers.findIndex(({ entries }) => entries[key]?.locked);
        fc.pre(lock !== -1);
        expect(resolveSettings(layers)[key]).toEqual(resolveSettings(layers.slice(0, lock + 1))[key]);
      }),
    );
  });

  it('the cap of the broadest scope holds, whatever the scopes below it say', () => {
    fc.assert(
      fc.property(cases(capped), ({ key, layers }) => {
        const lock = layers.findIndex(({ entries }) => entries[key]?.locked);
        const counting = lock === -1 ? layers : layers.slice(0, lock + 1);
        const cap = counting.map(({ entries }) => entries[key]?.cap).find((one) => one !== undefined);
        fc.pre(cap !== undefined);
        expect(isWithin(SETTINGS[key], resolveSettings(layers)[key].value, cap)).toBe(true);
      }),
    );
  });

  it('a setting that only narrows never gets wider on the way down', () => {
    fc.assert(
      fc.property(cases(narrowing), ({ key, layers }) => {
        for (let count = 1; count < layers.length; count++) {
          if (rank(layers[count]?.scope ?? 'platform') === 0) continue;
          const above = resolveSettings(layers.slice(0, count))[key];
          const { value } = resolveSettings(layers.slice(0, count + 1))[key];
          expect(isWithin(SETTINGS[key], value, above.cap)).toBe(true);
        }
      }),
    );
  });

  it('a value that was accepted applies, and one that was refused would not have', () => {
    fc.assert(
      fc.property(cases(), fc.nat(), ({ key, layers, value }, at) => {
        const { scopes } = SETTINGS[key];
        const scope = scopes[at % scopes.length] ?? 'platform';
        const above = layers.filter((layer) => rank(layer.scope) < rank(scope));
        const result = validateChange(SETTINGS, above, { key, scope, value });
        const own: SettingLayer = { scope, entries: { [key]: { value, locked: false } } };
        const after = resolveSettings([...above, own])[key];
        if (result.ok)
          expect(after).toMatchObject({ value: value as SettingValues[typeof key], capped: false });
        else expect(after.capped || after.lockedBy !== undefined).toBe(true);
      }),
      runs(3),
    );
  });
});
