import type { ConnectorPolicy, PermissionMode, ToolEffect, ToolRule } from '@yoke/contracts';
import { decideInMode, decideTool } from './connectors.ts';

/**
 * Connectors that the vendor's own program in a session connects to (ADR 0053): what their tools may do in
 * a turn, and when the sign-in of a person has to be renewed.
 */

export interface HarnessConnectorPolicy {
  name: string;
  policy: ConnectorPolicy;
  /** As far as they are known. */
  tools: readonly { name: string; readOnly: boolean }[];
  rules: {
    connector: ReadonlyMap<string, { effect: ToolEffect; locked: boolean }>;
    user: ReadonlyMap<string, ToolEffect>;
  };
  /** The tools that the owner of the session allowed for the rest of it. */
  allowedForSession: ReadonlySet<string>;
}

/** Harnesses write a tool like this where its own name has other characters. */
const inHarness = (tool: string): string => tool.replace(/[^A-Za-z0-9_-]/g, '_');

/**
 * The gateway's decisions as rules for the harness, which applies them itself: one for the connector, and
 * one for each tool with another effect. Under one written name the strictest counts.
 */
export function connectorToolRules(
  { name: server, policy, tools, rules, allowedForSession }: HarnessConnectorPolicy,
  mode: PermissionMode,
): ToolRule[] {
  const decide = (tool: string | undefined, readOnly: boolean): ToolEffect => {
    const connectorRule = tool === undefined ? undefined : rules.connector.get(tool);
    const userRule = tool === undefined ? undefined : rules.user.get(tool);
    const decision = decideTool({ policy, readOnly, connectorRule, userRule });
    const allowed = tool !== undefined && allowedForSession.has(tool);
    return decideInMode(decision, { mode, readOnly, allowedForSession: allowed }).effect;
  };
  const readOnly = new Map(tools.map((tool) => [tool.name, tool.readOnly]));
  const named = new Set([
    ...readOnly.keys(),
    ...rules.connector.keys(),
    ...rules.user.keys(),
    ...allowedForSession,
  ]);
  const others = decide(undefined, false);
  return [
    { server, tool: '*', effect: others },
    ...[...named].flatMap((tool): ToolRule[] => {
      const effect = decide(tool, readOnly.get(tool) ?? false);
      if (effect === others) return [];
      return [...new Set([tool, inHarness(tool)])].map((written) => ({ server, tool: written, effect }));
    }),
  ];
}

/** What is left of an access before a turn starts with it. Renewed during the turn when that is longer. */
export const SIGN_IN_MARGIN_MS = 5 * 60_000;
/** Less is as good as nothing. */
const LAST_MOMENTS_MS = 30_000;

export interface SignInState {
  version: number;
  expiresAt: Date | null;
  renewingUntil: Date | null;
  endedAt: Date | null;
}

/** What a machine has and cannot go on with: the server refused it, or it is about to end. */
export interface UnwantedAccess {
  version: number;
  refused: boolean;
}
interface Need {
  now: Date;
  unwanted?: UnwantedAccess | undefined;
}

/**
 * What to do with a sign-in that somebody needs now. `wait`: somebody else renews it. Two at once could end
 * it for good, because servers take a second use of the same renewal for a theft.
 */
export function signInStep(
  { version, expiresAt, renewingUntil, endedAt }: SignInState,
  { now, unwanted }: Need,
): 'use' | 'renew' | 'wait' | 'ended' {
  if (endedAt) return 'ended';
  const endsSoon = expiresAt !== null && expiresAt.getTime() - now.getTime() < SIGN_IN_MARGIN_MS;
  if (unwanted?.version !== version && !endsSoon) return 'use';
  return renewingUntil && renewingUntil > now ? 'wait' : 'renew';
}

/** Whether the access is still good for a while by itself, for when it could not be renewed. */
export const worksUntilEnd = (
  { version, expiresAt }: Pick<SignInState, 'version' | 'expiresAt'>,
  { now, unwanted }: Need,
): boolean =>
  !(unwanted?.refused && unwanted.version === version) &&
  (expiresAt === null || expiresAt.getTime() - now.getTime() > LAST_MOMENTS_MS);
