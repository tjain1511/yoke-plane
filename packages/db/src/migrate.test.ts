import { describe, expect, it } from 'vitest';
import { type Migration, pendingMigrations } from './migrate.ts';

const file = (version: string): Migration => ({ version, sql: '', checksum: `sum-${version}` });
const [first, second, third] = [file('0001_a'), file('0002_b'), file('0003_c')];

describe('pendingMigrations', () => {
  it('returns everything for an empty database and only new files afterwards', () => {
    expect(pendingMigrations([first, second], [])).toEqual([first, second]);
    expect(pendingMigrations([first, second, third], [first, second])).toEqual([third]);
    expect(pendingMigrations([first], [first])).toEqual([]);
  });

  it('rejects an edited migration', () => {
    expect(() => pendingMigrations([first], [{ ...first, checksum: 'other' }])).toThrow(/changed after/);
  });

  it('rejects a deleted migration and one inserted before an applied one', () => {
    expect(() => pendingMigrations([first], [first, second])).toThrow(/0002_b is missing/);
    expect(() => pendingMigrations([first, second, third], [first, third])).toThrow(/0003_c is missing/);
  });
});
