import type { SessionStatus } from '@yoke/contracts';
import { err, ok, type Result } from './result.ts';

/** What is stored of a session. The last two are never shown: to everybody it is gone. */
export const STORED_SESSION_STATUSES = ['open', 'archived', 'deleting', 'deleted'] as const;
export type StoredSessionStatus = SessionStatus | 'deleting' | 'deleted';

export type DeletionEvent =
  | 'delete' // somebody who may do it wants it gone
  | 'purge'; // none of its machines is left, and its content goes now

const TABLE: Record<StoredSessionStatus, Partial<Record<DeletionEvent, StoredSessionStatus>>> = {
  open: { delete: 'deleting' },
  archived: { delete: 'deleting' },
  deleting: { purge: 'deleted' },
  deleted: {},
};

/** There is no way back from a deletion. */
export function nextDeletionStatus(
  from: StoredSessionStatus,
  event: DeletionEvent,
): Result<StoredSessionStatus> {
  const to = TABLE[from][event];
  return to ? ok(to) : err(`session cannot handle "${event}" while ${from}`);
}

export const isSessionVisible = (status: StoredSessionStatus): status is SessionStatus =>
  status === 'open' || status === 'archived';

/** A deletion that takes longer than this waits for a provider that has trouble. */
export const DELETION_DELAYED_SECONDS = 600;
