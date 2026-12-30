import { EndReason } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { describeEnd, END_REASONS } from './end-reasons.ts';

describe('reasons why something ended', () => {
  it('has words for every reason of the contract, and for no others', () => {
    expect(Object.keys(END_REASONS).sort()).toEqual([...EndReason.options].sort());
  });

  it.each(EndReason.options)('%s reads like a sentence and shows no code', (reason) => {
    const text = describeEnd(reason);
    expect(text?.label).toMatch(/^[A-Z][^.]+[^.]$/);
    expect(text?.explanation).toMatch(/^[A-Z].+\.$/);
    expect(`${text?.label ?? ''} ${text?.explanation ?? ''}`).not.toMatch(/_/);
  });

  it('leaves other text alone', () => {
    expect(describeEnd('npm exited with 1')).toBeNull();
    expect(describeEnd(null)).toBeNull();
  });
});
