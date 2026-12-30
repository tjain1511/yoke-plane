import { ConnectorDenialCode } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { DENIALS, describeDenial } from './connector-denials.ts';

describe('reasons why a call was refused', () => {
  it('has words for every code of the contract, and for no others', () => {
    expect(Object.keys(DENIALS).sort()).toEqual([...ConnectorDenialCode.options].sort());
    expect(new Set(Object.values(DENIALS)).size).toBe(ConnectorDenialCode.options.length);
  });

  it.each(ConnectorDenialCode.options)('%s reads like a sentence and shows no code', (code) => {
    const text = describeDenial({ code, reason: 'the server said 502' });
    expect(text).toMatch(/^[A-Z].+\.$/);
    expect(text).not.toMatch(/_/);
  });

  it('adds what the connector said, and shows the words of events without a code', () => {
    expect(describeDenial({ code: 'upstream_error', reason: 'the connector cannot be reached' })).toBe(
      'The connector did not answer as expected. The connector cannot be reached.',
    );
    expect(describeDenial({ reason: 'the connector is disabled' })).toBe('The connector is disabled.');
    expect(describeDenial({ reason: 'Not allowed.' })).toBe('Not allowed.');
  });
});
