import type { Session, SessionState } from '@yoke/contracts';
import type { SessionsChange } from '../../api/queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { canPause, needOf } from '../machine/machine-need.ts';

export type SessionAction =
  | SessionsChange
  | 'open'
  | 'open_tab'
  | 'copy_link'
  | 'mark_read'
  | 'rename'
  | 'stop'
  | 'wake'
  | 'start_machine'
  | 'pause'
  | 'clear'
  | 'move';

/** A row of a list, or the session of the page. There, some things are known a moment later. */
export type ActionSession = Session & {
  /** Null: not known yet. */
  pinned: boolean | null;
  unread: boolean;
  state: SessionState | null;
};

const BUSY: readonly (SessionState | null)[] = ['working', 'awaiting_approval', 'queued', 'background'];
export const isBusy = ({ state }: ActionSession) => BUSY.includes(state);

const hasMachine = ({ machine }: Session) =>
  machine !== null && !['destroying', 'destroyed', 'failed'].includes(machine.status);

/** What a person can do with a session as it is now, in groups. The last one has what ends something. */
export function actionsOf(session: ActionSession, access: SessionAccess, isOpen = false): SessionAction[][] {
  const { pinned, unread, status } = session;
  const mayWrite = access === 'write';
  const groups: (SessionAction | false)[][] = [
    [!isOpen && 'open', 'open_tab', 'copy_link'],
    [
      pinned !== null && (pinned ? 'unpin' : 'pin'),
      // Who has it open has read it.
      unread && !isOpen && 'mark_read',
      mayWrite && 'rename',
    ],
    [
      mayWrite && isBusy(session) && 'stop',
      mayWrite && needOf(session) === 'wake' && 'wake',
      mayWrite && needOf(session) === 'start' && 'start_machine',
      mayWrite && canPause(session) && 'pause',
      mayWrite && status === 'open' && 'clear',
      mayWrite && 'move',
    ],
    [
      mayWrite && (status === 'archived' ? 'reopen' : 'archive'),
      mayWrite && hasMachine(session) && 'end',
      // Only admins see the sessions of others, and this is the one change that they may make to them.
      access !== 'viewer' && 'delete',
    ],
  ];
  return groups.map((group) => group.filter((action) => action !== false)).filter(({ length }) => length > 0);
}

/** Why an action that is shown cannot be taken now, or null. */
export function obstacleOf(action: SessionAction, session: ActionSession): string | null {
  if (action === 'move') return moveObstacle(session);
  return action === 'pause' && isBusy(session) ? 'Stop the agent first.' : null;
}

/** Why the session cannot move to another provider now, or null. */
export function moveObstacle(session: ActionSession): string | null {
  if (session.status === 'archived') return 'Reopen the session first.';
  return isBusy(session) ? 'Wait until the agent is done, or stop it.' : null;
}

/** Why a change to several sessions leaves this one out, or null. */
export function changeObstacle(
  change: SessionsChange,
  session: ActionSession,
  access: SessionAccess,
): string | null {
  if (actionsOf(session, access).flat().includes(change)) return null;
  if (change === 'pin') return 'It is pinned already.';
  if (change === 'unpin') return 'It is not pinned.';
  if (access === 'viewer') return 'Your role can only read sessions.';
  if (access === 'not_owner') return 'It belongs to someone else.';
  if (change === 'end') return 'It has no machine to end.';
  return change === 'archive' ? 'It is archived already.' : 'It is open already.';
}
