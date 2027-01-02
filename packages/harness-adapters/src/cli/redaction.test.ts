import { expect, it } from 'vitest';
import { SecretFilter } from './redaction.ts';

it('removes a streamed secret whole that begins like another one, or overlaps it', () => {
  const filter = new SecretFilter({ SHORT: 'token-1', LONG: 'token-1-and-more', OTHER: 'more-of-it' });
  const shown = ['a token-1', '-and-', 'more b token-1', ' c token-1-and-more', '-of-it d token-1'];
  expect([...shown.map((text) => filter.delta(text)), filter.flush()].join('')).toBe(
    'a [redacted] b [redacted] c [redacted]-of-it d [redacted]',
  );
});
