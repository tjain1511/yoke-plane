import type { CostBudget } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@yoke/ui';
import type { UsageFilter } from '../../api/governance.ts';
import { useUsage } from '../../api/governance-queries.ts';
import { formatDateTime } from '../../lib/format.ts';
import { useOrg } from '../shell/org-context.ts';
import { formatCount, formatUsd } from '../usage/amounts.ts';
import { Meter } from './meter.tsx';

function nameOf({ scope, label }: CostBudget): string {
  if (scope === 'organization') return 'The whole organization';
  return scope === 'user' ? 'You' : (label ?? 'A project');
}

function hintOf({ level, resetsAt, unpricedTurns }: CostBudget): string {
  const reset = `Resets on ${formatDateTime(resetsAt)}.`;
  const missing =
    unpricedTurns === 0
      ? ''
      : ` ${unpricedTurns === 1 ? '1 turn has' : `${formatCount(unpricedTurns)} turns have`} no price and ${unpricedTurns === 1 ? 'is' : 'are'} not in it, so more was spent.`;
  const state = level === 'exceeded' ? 'Used up: no turn with an API key starts. ' : '';
  return `${state}${reset}${missing}`;
}

/** The limits on money that the reader may see. Nothing when none is set. */
export function CostBudgets({ filter }: { filter: Omit<UsageFilter, 'accountMode'> }) {
  const { slug } = useOrg();
  // The same request as the costs of API keys below, which also say when it fails.
  const usage = useUsage(slug, { ...filter, accountMode: 'api_key' });
  const budgets = usage.data?.costBudgets ?? [];
  if (budgets.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Budgets</CardTitle>
        <CardDescription>
          For turns with API keys. Turns that run when a budget is used up go on, so it can end a little above
          it. The limits come from{' '}
          <Link
            to="/o/$orgSlug/settings/rules"
            params={{ orgSlug: slug }}
            className="rounded-sm underline underline-offset-4 hover:text-foreground"
          >
            Rules and limits
          </Link>
          .
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-6">
        {budgets.map((budget) => (
          <Meter
            key={`${budget.scope}:${budget.id}`}
            label={nameOf(budget)}
            value={budget.usedMicros}
            limit={budget.limitMicros}
            text={`${formatUsd(budget.usedMicros)} of ${formatUsd(budget.limitMicros)}`}
            hint={hintOf(budget)}
          />
        ))}
      </CardContent>
    </Card>
  );
}
