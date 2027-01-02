import { fc } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';
import { toJson } from './values.ts';

/** Any UTF-16 there can be, with NUL and halves of pairs. */
const text = fc
  .array(fc.oneof(fc.constantFrom(0, 0xd83d, 0xde00, 0x5c, 0x75), fc.nat(0xffff)), { maxLength: 8 })
  .map((units) => String.fromCharCode(...units));

it('jsonb can hold any value, and gives back those that it can hold as they are', () => {
  const value = fc.object({ key: text, values: [text, fc.integer(), fc.boolean(), fc.constant(null)] });
  fc.assert(
    fc.property(value, (value) => {
      const json = toJson(value);
      // PostgreSQL refuses both, as characters and as escapes.
      const strings: string[] = [];
      const read: unknown = JSON.parse(json, (key, item: unknown) => {
        strings.push(key, ...(typeof item === 'string' ? [item] : []));
        return item;
      });
      expect(strings.filter((one) => one.includes('\0') || Buffer.from(one).toString() !== one)).toEqual([]);
      const before = JSON.stringify(value);
      if (!/\\u0000|\\ud[89a-f]/.test(before)) expect(read).toEqual(JSON.parse(before));
    }),
  );
});
