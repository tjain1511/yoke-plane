import type {
  ConnectorPolicy,
  ConnectorToolChanges,
  ConnectorToolView,
  PermissionMode,
  ToolEffect,
} from '@yoke/contracts';

const STRICTNESS: Record<ToolEffect, number> = { allow: 0, ask: 1, deny: 2 };
const stricter = (a: ToolEffect, b: ToolEffect): ToolEffect => (STRICTNESS[a] >= STRICTNESS[b] ? a : b);

export interface ToolPolicyInput {
  policy: ConnectorPolicy;
  /** The server's own mark on the tool. */
  readOnly: boolean;
  /** The connector's rule for this tool. */
  connectorRule?: { effect: ToolEffect; locked: boolean } | undefined;
  /** The rule of the user whose agent calls. */
  userRule?: ToolEffect | undefined;
}
export type ToolDecision = Pick<ConnectorToolView, 'effect' | 'decidedBy' | 'locked'>;

/**
 * What happens when a user's agent calls a tool. The connector's rule for the tool comes before its
 * read-only setting and its default. The user's own rule replaces the result, but under a lock it can
 * only make it stricter.
 */
export function decideTool({ policy, readOnly, connectorRule, userRule }: ToolPolicyInput): ToolDecision {
  const base: ToolDecision = connectorRule
    ? { effect: connectorRule.effect, decidedBy: 'connector', locked: connectorRule.locked || policy.locked }
    : readOnly && policy.allowReadOnly
      ? { effect: 'allow', decidedBy: 'read_only', locked: policy.locked }
      : { effect: policy.defaultEffect, decidedBy: 'default', locked: policy.locked };
  if (userRule === undefined) return base;
  const effect = base.locked ? stricter(base.effect, userRule) : userRule;
  // A rule that repeats the default is still a decision, which the auto mode does not override.
  const repeats = effect === base.effect && (base.locked || base.decidedBy !== 'default');
  return repeats ? base : { ...base, effect, decidedBy: 'user' };
}

export interface ModeInput {
  mode: PermissionMode;
  readOnly: boolean;
  /** Whether the setting `connector.defaultEffect` lets connectors run tools without asking. */
  mayAllow: boolean;
}

/**
 * What the permission mode of a turn makes of a decision. `auto` covers what nobody decided about: the
 * default of a connector that was added to the session. Rules for a tool, locks and what the organization
 * does not allow still ask. `plan` leaves only tools that the server marks as reading.
 */
export function decideInMode(
  decision: ToolDecision,
  { mode, readOnly, mayAllow }: ModeInput,
): { effect: ToolEffect; planned: boolean } {
  const { effect, decidedBy, locked } = decision;
  if (mode === 'plan' && !readOnly && effect !== 'deny') return { effect: 'deny', planned: true };
  const undecided = effect === 'ask' && decidedBy === 'default' && !locked;
  return { effect: mode === 'auto' && undecided && mayAllow ? 'allow' : effect, planned: false };
}

/**
 * Longest name the gateway gives a tool. Harnesses put `mcp__yoke__` in front, and models accept 64
 * characters.
 */
export const MAX_EXPOSED_TOOL_NAME = 64 - 'mcp__yoke__'.length;
const SEPARATOR = '__';

/**
 * The name the agent sees for a tool: `<connector>__<tool>`. A tool name that is too long or has
 * characters that models do not accept is cut and marked with a hash, so it stays the same over time
 * and different from its neighbours.
 */
export function exposedToolName(connector: string, tool: string): string {
  const prefix = `${connector}${SEPARATOR}`;
  const room = MAX_EXPOSED_TOOL_NAME - prefix.length;
  const safe = tool.replace(/[^A-Za-z0-9_-]/g, '_');
  if (safe === tool && tool.length <= room) return prefix + tool;
  const mark = `_${fnv1a(tool)}`;
  return prefix + safe.slice(0, room - mark.length) + mark;
}

/** The connector an exposed name belongs to. Connector names never contain the separator. */
export function connectorOfTool(exposedName: string): string | null {
  const end = exposedName.indexOf(SEPARATOR);
  return end > 0 ? exposedName.slice(0, end) : null;
}

/** 32-bit FNV-1a in hex. Tells names apart; it protects nothing. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

/** Compares two tool lists, given as a hash of each tool by name. */
export function toolChanges(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): ConnectorToolChanges {
  return {
    added: [...after.keys()].filter((name) => !before.has(name)),
    removed: [...before.keys()].filter((name) => !after.has(name)),
    changed: [...after].filter(([name, hash]) => (before.get(name) ?? hash) !== hash).map(([name]) => name),
  };
}
