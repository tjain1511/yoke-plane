import type { ConnectorDenialCode } from '@yoke/contracts';
import { sentence } from './format.ts';

/** Why the gateway refused a call, and what somebody can do about it. */
export const DENIALS: Record<ConnectorDenialCode, string> = {
  unknown_tool: 'The connector has no such tool.',
  not_granted: 'This session has no access to the connector. Its owner can add it under “Connectors”.',
  connector_disabled: 'The connector is disabled.',
  command_not_allowed: 'This installation does not allow connectors that run a command.',
  credential_missing: 'The credential is missing or was removed. Add it in the settings of the connector.',
  sign_in_required: 'A sign-in to the connector is needed. Sign in again in the settings of the connector.',
  credential_unreadable: 'The stored credential cannot be read any more. It has to be added again.',
  policy_denied: 'The policy of the connector denies this tool.',
  plan_mode: 'The session is in plan mode, and the connector does not say that this tool only reads.',
  policy_locked: 'An administrator denied this tool and locked the rule.',
  upstream_error: 'The connector did not answer as expected.',
};

export interface Denial {
  /** Missing in events from before there were codes. */
  code?: ConnectorDenialCode | undefined;
  /** The gateway's own sentence, which can name what went wrong. */
  reason: string;
}

export function describeDenial({ code, reason }: Denial): string {
  if (code === undefined) return sentence(reason);
  // Only here does the gateway know more than the code says.
  return code === 'upstream_error' ? `${DENIALS[code]} ${sentence(reason)}`.trim() : DENIALS[code];
}
