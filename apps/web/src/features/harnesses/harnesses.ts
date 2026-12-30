import { type CoolingReason, type HarnessAuthMode, HarnessKind, type HarnessView } from '@yoke/contracts';

/** What people call them. Everything else about a harness comes from the API. */
export const HARNESS_NAMES: Record<HarnessKind, string> = {
  fake: 'Scripted (development)',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

/** The harness that owns a tool, or null for the tool of a connector. */
export function toolOwner(connector: string): string | null {
  const kind = HarnessKind.safeParse(connector);
  return kind.success ? HARNESS_NAMES[kind.data] : null;
}

/** Why a shared account rests, after "because". */
export const COOLING_REASONS: Record<CoolingReason, string> = {
  authentication: 'its key was refused',
  rate_limit: 'its vendor reported a limit',
};

export const AUTH_MODE_NAMES: Record<HarnessAuthMode, string> = {
  api_key: 'API key',
  subscription_stored: 'Stored subscription',
  subscription_in_session: 'Sign-in inside the session',
};

/** Enabled, but the person has no login for it. */
export const lacksAccount = ({ enabled, requiresAccount, accounts }: HarnessView): boolean =>
  enabled && requiresAccount && accounts.length === 0;

/** Why the person cannot start a session with it, or null. */
export function harnessProblem(harness: HarnessView): string | null {
  if (!harness.enabled) return 'not enabled on this installation';
  return lacksAccount(harness) ? 'needs an account' : null;
}
