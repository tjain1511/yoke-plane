import { EndReason } from '@yoke/contracts';

export interface EndReasonText {
  /** A few words, usable as a title. */
  label: string;
  /** What happened and what it means for the person. */
  explanation: string;
}

/** Why the platform ended a machine or a turn, in words. */
export const END_REASONS: Record<EndReason, EndReasonText> = {
  user_ended: {
    label: 'The session was ended',
    explanation: 'Someone ended this session, so its machine and files are gone. The conversation is kept.',
  },
  user_removed: {
    label: 'The owner left the organization',
    explanation:
      'The person who owned this session is no longer a member, so its machine and files are gone. The conversation is kept.',
  },
  expired: {
    label: 'The machine reached its time limit',
    explanation: 'Machines only live for a limited time. Send a message to continue on a new one.',
  },
  machine_expired: {
    label: 'The machine reached its time limit',
    explanation: 'It was shut down while the agent was working. Send the message again to use a new machine.',
  },
  idle_no_pause: {
    label: 'The machine was shut down because nothing was happening',
    explanation:
      'This provider cannot pause machines, so its files are gone. The next message starts a new one.',
  },
  pause_failed: {
    label: 'The machine could not be paused',
    explanation: 'It was shut down instead and its files are gone. The next message starts a new one.',
  },
  machine_lost: {
    label: 'The machine disappeared',
    explanation: 'The provider no longer has it, and its files are gone. The next message starts a new one.',
  },
  runtime_lost: {
    label: 'The machine stopped answering',
    explanation: 'It was given up after a while without a sign of life. The next message starts a new one.',
  },
  boot_timeout: {
    label: 'The machine did not start in time',
    explanation: 'It never reported that it was ready. Trying again usually helps.',
  },
  provision_failed: {
    label: 'The machine could not be created',
    explanation:
      'The provider refused or failed to create it. Try again, or ask an administrator if it repeats.',
  },
};

/** Null for text the platform did not write, for example an error of the harness. */
export function describeEnd(reason: string | null): EndReasonText | null {
  const known = EndReason.safeParse(reason);
  return known.success ? END_REASONS[known.data] : null;
}
