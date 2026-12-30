import { expect, it } from 'vitest';
import { LIMITS } from '../../demo/demo-data.ts';
import { effectiveSettings } from './effective-settings.ts';

it('adds the approval timeout and the rule for built-in tools when the session recorded them', () => {
  expect(effectiveSettings(LIMITS)).toHaveLength(2);
  const settings = {
    'session.approvalTimeoutSeconds': { value: 3_600, source: 'platform', capped: false },
    'tools.builtinEffect': { value: 'deny', source: 'project', capped: false },
  } as const;
  expect(effectiveSettings({ ...LIMITS, settings }).slice(2)).toEqual([
    { name: 'Approvals wait for', value: '1 hour', source: 'platform default' },
    { name: 'Built-in tools', value: 'denied', source: 'set by the project' },
  ]);
});
