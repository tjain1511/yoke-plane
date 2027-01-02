import { expect, it } from 'vitest';
import { compactCommand } from './compaction.ts';

it('knows the command, and what comes after it', () => {
  expect(compactCommand('/compact')).toEqual({ instructions: '' });
  expect(compactCommand(' /compact  keep the API notes\nand the plan ')).toEqual({
    instructions: 'keep the API notes\nand the plan',
  });
});

it('leaves every other message alone', () => {
  for (const text of ['/compaction', '/compact-all', 'use /compact', '/tools:compact', 'compact', '']) {
    expect(compactCommand(text)).toBeUndefined();
  }
});
