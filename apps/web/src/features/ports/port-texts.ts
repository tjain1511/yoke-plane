import type { AccessEndReason, AccessGrant, AccessRefusal } from '@yoke/contracts';

/** Why a page is gone from the list. */
export const PAGE_ENDS: Record<AccessEndReason, string> = {
  closed: 'It was closed.',
  expired: 'Its time was over. Open it again to go on.',
  unused: 'It was not opened in time.',
  idle: 'Nothing happened on it for too long.',
  ended_by_user: 'It was closed from another page.',
  ended_by_admin: 'An admin closed it.',
  session_ended: 'The session has ended.',
  machine_paused: 'The machine was paused. Send a message to wake it, then open the port again.',
  machine_stopped: 'The machine was shut down. The next message starts a new one.',
  signed_out: 'You were signed out.',
  permission_lost: 'The role or the membership of whoever opened it changed.',
  disabled: 'A setting of your organization no longer allows it.',
  machine_unreachable: 'The machine could not be reached.',
  refused_by_machine: 'The machine refused it.',
  platform_unavailable: 'The platform was interrupted. Open it again.',
  server_stopped: 'Nothing listens on it any more.',
};

/** A page that came with a server goes with it, and nobody has to be told. */
export const goesQuietly = ({ followsServer }: AccessGrant, reason: AccessEndReason | null): boolean =>
  followsServer &&
  (reason === 'server_stopped' ||
    reason === 'machine_paused' ||
    reason === 'machine_stopped' ||
    reason === 'session_ended');

/** Why no port can be opened now. Null: it is not for this person, so nothing is shown. */
export const PAGE_REFUSALS: Record<AccessRefusal, string | null> = {
  permission: null,
  not_owner: 'Only the owner of a session can open ports of its machine.',
  disabled: 'Port forwarding is turned off by a setting of your organization or project.',
  names_off: null,
  port_not_allowed: 'This port is not allowed here.',
  public_not_allowed: 'A setting of your organization does not allow public ports.',
  session_ended: 'The session has ended.',
  machine_not_running: 'The machine is not running. Send a message to start or wake it.',
  not_supported: 'This machine cannot forward ports.',
  not_configured: 'This installation has no address for pages of a machine. An operator can set one up.',
};

export const isAllowed = (port: number, allowed: readonly string[]): boolean =>
  allowed.some((range) => {
    const [first, last = first] = range.split('-').map(Number);
    return first !== undefined && last !== undefined && port >= first && port <= last;
  });

/** What is wrong with a port that somebody typed, or null. The API has the last word. */
export function portProblem(typed: string, allowed: readonly string[]): string | null {
  const port = Number(typed);
  if (!/^\d{1,5}$/.test(typed) || port < 1 || port > 65_535) return 'Enter a number from 1 to 65535.';
  return isAllowed(port, allowed) ? null : `Port ${typed} is not allowed here.`;
}

/** Which ports are allowed, or null when all are. */
export const allowedHint = (allowed: readonly string[]): string | null =>
  allowed.includes('1-65535')
    ? null
    : allowed.length === 0
      ? 'No port is allowed here.'
      : `Allowed: ${allowed.join(', ')}`;
