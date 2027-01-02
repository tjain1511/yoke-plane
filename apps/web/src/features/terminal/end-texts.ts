import type { AccessEndReason, AccessRefusal } from '@yoke/contracts';

export interface EndText {
  title: string;
  explanation: string;
  /** A new one opens by itself when the machine runs again. */
  untilMachineRuns?: true;
}

/** Why a terminal ended, in words. */
export const END_TEXTS: Record<AccessEndReason, EndText> = {
  closed: { title: 'The shell ended', explanation: 'Open a new one to go on.' },
  expired: {
    title: 'The time for this terminal is over',
    explanation: 'Terminals stay open for a limited time. Open a new one to go on.',
  },
  unused: { title: 'The terminal was not opened in time', explanation: 'Try again.' },
  idle: {
    title: 'The terminal was closed because nothing happened',
    explanation: 'Open a new one to go on.',
  },
  ended_by_user: { title: 'The terminal was ended', explanation: 'It was ended from another page.' },
  ended_by_admin: {
    title: 'An admin ended the terminal',
    explanation: 'Ask an admin of your organization if you did not expect this.',
  },
  session_ended: {
    title: 'The session has ended',
    explanation: 'Its machine is gone, and the terminal with it.',
  },
  machine_paused: {
    title: 'The machine was paused',
    explanation: 'A new terminal opens when it is awake again.',
    untilMachineRuns: true,
  },
  machine_stopped: {
    title: 'The machine was shut down',
    explanation: 'Its files are gone. A new terminal opens when there is another one.',
    untilMachineRuns: true,
  },
  signed_out: { title: 'You were signed out', explanation: 'Sign in again to open a terminal.' },
  permission_lost: {
    title: 'You may no longer open a terminal here',
    explanation: 'Your role changed, or you are no longer a member of this organization.',
  },
  disabled: {
    title: 'Terminals were turned off',
    explanation: 'A setting of your organization no longer allows them here.',
  },
  machine_unreachable: {
    title: 'The machine could not be reached',
    explanation: 'It did not open its side of the connection, or lost it. Try again.',
  },
  refused_by_machine: {
    title: 'The machine could not open a terminal',
    explanation: 'Its image may lack a program that terminals need.',
  },
  // Of pages only.
  server_stopped: { title: 'The server stopped', explanation: 'Start it again to go on.' },
  platform_unavailable: {
    title: 'The connection to the platform was interrupted',
    explanation: 'Try again in a moment.',
  },
};

/** The connection broke, and nobody said why. */
export const LOST: EndText = {
  title: 'The connection was lost',
  explanation: 'Check your network, then open a new terminal.',
};

/** The same terminal was opened in another tab of the browser, or in a copy of this one. */
export const ELSEWHERE: EndText = {
  title: 'The terminal goes on in another tab',
  explanation: 'Open a new one to work here as well.',
};

/** Why the button does nothing now. Null: the person cannot have a terminal here, so it is not shown. */
export const REFUSAL_TEXTS: Record<AccessRefusal, string | null> = {
  permission: null,
  not_owner: null,
  disabled: null,
  names_off: null,
  port_not_allowed: null,
  public_not_allowed: null,
  session_ended: 'The session has ended.',
  machine_not_running: 'The machine is not running. Send a message to start or wake it.',
  not_supported: 'This machine cannot offer a terminal.',
  not_configured: null,
};
