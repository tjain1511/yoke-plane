import { describe, expect, it } from 'vitest';
import { canDeleteSession } from './permissions.ts';
import { isSessionVisible, nextDeletionStatus, STORED_SESSION_STATUSES } from './session-deletion.ts';

describe('deleting a session', () => {
  it('goes one way, from open and from archived', () => {
    for (const from of ['open', 'archived'] as const) {
      expect(nextDeletionStatus(from, 'delete')).toEqual({ ok: true, value: 'deleting' });
      expect(nextDeletionStatus(from, 'purge').ok).toBe(false);
    }
    expect(nextDeletionStatus('deleting', 'purge')).toEqual({ ok: true, value: 'deleted' });
    expect(nextDeletionStatus('deleting', 'delete').ok).toBe(false);
    for (const event of ['delete', 'purge'] as const)
      expect(nextDeletionStatus('deleted', event).ok).toBe(false);
  });

  it('hides it at once', () => {
    expect(STORED_SESSION_STATUSES.filter(isSessionVisible)).toEqual(['open', 'archived']);
  });

  it('is for the owner and for admins', () => {
    const session = { ownerUserId: 'owner', projectId: 'p' };
    const may = (userId: string, role: 'viewer' | 'member' | 'admin' | 'owner', rest = {}) =>
      canDeleteSession({ userId, role, ...rest }, session);
    expect(may('owner', 'member')).toBe(true);
    expect(may('owner', 'viewer')).toBe(false);
    expect(may('other', 'member')).toBe(false);
    expect(may('other', 'admin')).toBe(true);
    expect(may('other', 'owner')).toBe(true);
  });

  it('takes a scope of its own for a token, and its project', () => {
    const session = { ownerUserId: 'owner', projectId: 'p' };
    const token = (scopes: Parameters<typeof canDeleteSession>[0]['scopes'], onlyProjectId?: string) =>
      ['owner', 'other'].map((userId) =>
        canDeleteSession({ userId, role: 'admin', scopes, onlyProjectId }, session),
      );
    expect(token(new Set(['session.end', 'session.read_all']))).toEqual([false, false]);
    expect(token(new Set(['session.delete']))).toEqual([true, false]);
    expect(token(new Set(['session.delete_all']))).toEqual([false, true]);
    expect(token(new Set(['session.delete', 'session.delete_all']), 'p')).toEqual([true, true]);
    expect(token(new Set(['session.delete', 'session.delete_all']), 'q')).toEqual([false, false]);
  });
});
