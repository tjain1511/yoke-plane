import { fc, runs } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';
import { rangeOf, rangeStart } from './ranges.ts';

const place = fc.oneof(fc.constant(''), fc.nat(40).map(String), fc.constant('9'.repeat(30)));
const header = fc.oneof(
  fc.tuple(place, place).map(([first, last]) => `bytes=${first}-${last}`),
  fc.string(),
);

it('a part is inside the file, is not empty, and begins where reading began', () => {
  fc.assert(
    fc.property(header, fc.nat(30), (header, bytes) => {
      const range = rangeOf(header, bytes);
      if (range === null || range === 'unsatisfiable') return;
      expect(range.start).toBeGreaterThanOrEqual(0);
      expect(range.end).toBeGreaterThanOrEqual(range.start);
      expect(range.end).toBeLessThan(bytes);
      // Before the size is known, only an ending is read from another place.
      if (!header.startsWith('bytes=-')) expect(rangeStart(header)).toBe(range.start);
    }),
    runs(10),
  );
});

it('a file that is read in parts of any size is the whole file', () => {
  fc.assert(
    fc.property(fc.uint8Array(), fc.integer({ min: 1, max: 12 }), (file, size) => {
      const parts: number[] = [];
      for (let start = 0; ; start += size) {
        const range = rangeOf(`bytes=${String(start)}-${String(start + size - 1)}`, file.length);
        if (range === 'unsatisfiable' || range === null) break;
        parts.push(...file.subarray(range.start, range.end + 1));
      }
      expect(parts).toEqual([...file]);
    }),
  );
});
