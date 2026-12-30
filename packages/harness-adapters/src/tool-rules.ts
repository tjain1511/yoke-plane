import type { ToolRule, TurnStart } from '@yoke/contracts';

const STRICTNESS = { deny: 2, ask: 1, allow: 0 } as const;

/**
 * The effect for one tool. `*` matches any server or tool. The most specific rule wins (a named
 * server counts for more than a named tool), then the strictest. No matching rule means `deny`.
 */
export function toolEffect(rules: readonly ToolRule[], server: string, tool: string): ToolRule['effect'] {
  let best: { rank: number; effect: ToolRule['effect'] } | undefined;
  for (const rule of rules) {
    if (rule.server !== '*' && rule.server !== server) continue;
    if (rule.tool !== '*' && rule.tool !== tool) continue;
    const specificity = (rule.server === '*' ? 0 : 2) + (rule.tool === '*' ? 0 : 1);
    const rank = specificity * 3 + STRICTNESS[rule.effect];
    if (!best || rank > best.rank) best = { rank, effect: rule.effect };
  }
  return best?.effect ?? 'deny';
}

/**
 * Whether a harness may be told to ask nothing at all: in the auto mode, when no rule holds anything
 * back. Otherwise it asks about everything, and the rules answer.
 */
export const runsUnattended = ({
  permissionMode,
  toolRules,
}: Pick<TurnStart, 'permissionMode' | 'toolRules'>): boolean =>
  permissionMode === 'auto' &&
  toolRules.some(({ server, tool }) => server === '*' && tool === '*') &&
  toolRules.every(({ effect }) => effect === 'allow');
