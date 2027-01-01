import type { ToolRule } from '@yoke/contracts';
import { filesShown, onlyReads } from '../cli/reading.ts';
import type { ToolCall } from '../cli/turn-output.ts';
import { toolEffect } from '../tool-rules.ts';

export const ANTIGRAVITY = 'antigravity';

/** Built-in tools by the permission Antigravity checks for them. */
const ACTIONS: Record<string, readonly string[]> = {
  command: ['run_command'],
  read_file: ['read_file'],
  write_file: ['write_file', 'edit_file'],
  read_url: ['read_url'],
  execute_url: ['execute_url'],
};

/** Whether a call is one that a person or the plan mode can hold back. */
export const mayBeHeld = ({ server, tool }: Pick<ToolCall, 'server' | 'tool'>): boolean =>
  server !== ANTIGRAVITY || Object.values(ACTIONS).some((tools) => tools.includes(tool));

type Effect = ToolRule['effect'];
export type Permissions = Record<Effect, string[]>;

/** The strictest, for a permission that covers several tools. */
const strictest = (effects: readonly Effect[]): Effect =>
  effects.includes('deny') ? 'deny' : effects.includes('ask') ? 'ask' : 'allow';

/**
 * Tool rules as Antigravity permissions, where `deny` beats `ask` and `ask` beats `allow`. Each permission is
 * in one of them: without a rule Antigravity decides itself, for example to write files unasked. It reads them
 * when it starts and never again, so it asks about all that another mode would hold back, and the rules answer.
 * Otherwise a message in another mode could not go to an agent whose background work goes on.
 */
export function permissions(
  rules: readonly ToolRule[],
  /** MCP servers of plugins. */
  servers: readonly string[] = [],
): Permissions {
  const all: Permissions = { allow: [], ask: [], deny: [] };
  for (const [action, tools] of Object.entries(ACTIONS)) {
    // One permission for two tools: a refusal of one refuses both, a question names the tool.
    const effect = strictest(tools.map((tool) => toolEffect(rules, ANTIGRAVITY, tool)));
    all[effect === 'deny' ? 'deny' : 'ask'].push(`${action}(*)`);
  }

  // The gateway decides about its own tools, in every mode.
  addServer(all, rules, 'yoke');
  const held = rules.map((rule) => (rule.effect === 'allow' ? { ...rule, effect: 'ask' as const } : rule));
  for (const server of servers) addServer(all, held, server);
  return all;
}

function addServer(all: Permissions, rules: readonly ToolRule[], server: string): void {
  const applying = rules.filter((rule) => rule.tool !== '*' && [server, '*'].includes(rule.server));
  const others = toolEffect(rules, server, '*');
  const named = [...new Set(applying.map(({ tool }) => tool))].map(
    (tool) => [tool, toolEffect(rules, server, tool)] as const,
  );
  const rank = { allow: 0, ask: 1, deny: 2 };
  // A stricter one for all tools would also cover the milder ones. Without one Antigravity asks, and the
  // rules answer.
  if (named.every(([, effect]) => rank[others] <= rank[effect])) all[others].push(`mcp(${server}/*)`);
  for (const [tool, effect] of named) if (effect !== others) all[effect].push(`mcp(${server}/${tool})`);
}

/** The files that a call shows, when it does nothing else. */
export function filesRead({ tool, args }: ToolCall): string[] | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  if (tool === 'read_file') return 'Path' in args && typeof args.Path === 'string' ? [args.Path] : undefined;
  return tool === 'run_command' && 'CommandLine' in args && typeof args.CommandLine === 'string'
    ? filesShown(args.CommandLine)
    : undefined;
}

/** Whether a call changes nothing, for the plan mode. */
export function reads({ tool, args }: ToolCall): boolean {
  if (tool === 'read_file' || tool === 'read_url') return true;
  if (tool !== 'run_command' || typeof args !== 'object' || args === null) return false;
  return 'CommandLine' in args && typeof args.CommandLine === 'string' && onlyReads(args.CommandLine);
}
