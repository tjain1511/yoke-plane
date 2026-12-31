import type { AccessEndReason, AccessRefusal, DesktopProblem, DesktopStep } from '@yoke/contracts';
import { END_TEXTS, type EndText } from '../terminal/end-texts.ts';
import type { LinkTexts } from '../terminal/terminal-link.ts';

/** Where the words of a terminal do not fit. */
const ENDED: Partial<Record<AccessEndReason, EndText>> = {
  closed: { title: 'The desktop ended', explanation: 'Open it again to go on.' },
  expired: {
    title: 'The time for this desktop is over',
    explanation: 'It stays open for a limited time. Programs on it go on. Open it again to see them.',
  },
  unused: { title: 'The desktop was not opened in time', explanation: 'Try again.' },
  idle: {
    title: 'The desktop was closed because nobody used it',
    explanation: 'Programs on it go on. Open it again to see them.',
  },
  ended_by_user: { title: 'The desktop was closed', explanation: 'It was closed from another page.' },
  ended_by_admin: {
    title: 'An admin closed the desktop',
    explanation: 'Ask an admin of your organization if you did not expect this.',
  },
  session_ended: {
    title: 'The session has ended',
    explanation: 'Its machine is gone, and the desktop with it.',
  },
  machine_paused: {
    title: 'The machine was paused',
    explanation: 'Send a message to wake it, then open the desktop again.',
  },
  machine_stopped: {
    title: 'The machine was shut down',
    explanation: 'The next message starts a new one. Then open the desktop again.',
  },
  signed_out: { title: 'You were signed out', explanation: 'Sign in again to open the desktop.' },
  permission_lost: {
    title: 'You may no longer open the desktop here',
    explanation: 'Your role changed, or you are no longer a member of this organization.',
  },
  disabled: {
    title: 'The rules for desktops changed',
    explanation:
      'A setting of your organization no longer allows this one. Open it again to see what it allows.',
  },
  refused_by_machine: {
    title: 'The machine could not show its desktop',
    explanation: 'Try again in a moment.',
  },
};

const PROBLEMS: Record<DesktopProblem, EndText> = {
  unsupported_system: {
    title: 'This machine cannot show a desktop',
    explanation: 'Its image has none, and Yoke Plane cannot install one there.',
  },
  no_space: {
    title: 'The disk of the machine is too full',
    explanation: 'A desktop needs about 1 GB. Make room, then try again.',
  },
  install_failed: {
    title: 'The desktop could not be installed',
    explanation: 'The machine may not reach the packages of its system. Try again.',
  },
  start_failed: { title: 'The desktop did not start', explanation: 'Try again.' },
};

export const DESKTOP_TEXTS: LinkTexts = {
  ended: (reason, problem) => (problem ? PROBLEMS[problem] : (ENDED[reason] ?? END_TEXTS[reason])),
  lost: { title: 'The connection was lost', explanation: 'Check your network, then open the desktop again.' },
  notOpened: 'The desktop could not be opened',
};

export const STEP_TEXTS: Record<DesktopStep, { title: string; explanation: string | null }> = {
  installing: {
    title: 'Installing the desktop',
    explanation: 'Once per machine. It takes about a minute, and the agent can go on meanwhile.',
  },
  starting: { title: 'Starting the desktop', explanation: null },
};

/** Why the button does nothing now. Null: the person cannot have a desktop here, so it is not shown. */
export const DESKTOP_REFUSALS: Record<AccessRefusal, string | null> = {
  permission: null,
  not_owner: null,
  disabled: null,
  names_off: null,
  port_not_allowed: null,
  public_not_allowed: null,
  not_configured: null,
  session_ended: 'The session has ended.',
  machine_not_running: 'The machine is not running. Send a message to start or wake it.',
  not_supported: 'This machine cannot show a desktop.',
};
