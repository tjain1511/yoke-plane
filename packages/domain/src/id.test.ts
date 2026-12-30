import { describe, expect, it } from 'vitest';
import { parseOrganizationId } from './id.ts';

describe('parseOrganizationId', () => {
  it('normalizes case', () => {
    expect(parseOrganizationId('3F2504E0-4F89-41D3-9A0C-0305E82C3301')).toBe(
      '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    );
  });

  it.each(['', 'acme', '3f2504e0-4f89-41d3-9a0c-0305e82c3301 '])('rejects %j', (value) => {
    expect(() => parseOrganizationId(value)).toThrow(TypeError);
  });
});
