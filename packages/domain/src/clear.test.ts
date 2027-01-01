import type { TurnStatus } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { clearRefusal } from './clear.ts';

describe('clearing a conversation', () => {
  it('waits for every turn, also one that is only queued', () => {
    const unfinished: TurnStatus[] = ['queued', 'dispatched', 'running'];
    for (const status of unfinished)
      expect(clearRefusal('open', ['completed', status])).toBe('turn_unfinished');
    expect(clearRefusal('open', ['completed', 'failed', 'interrupted'])).toBeNull();
    expect(clearRefusal('open', [])).toBeNull();
    expect(clearRefusal('archived', [])).toBe('session_closed');
  });
});
