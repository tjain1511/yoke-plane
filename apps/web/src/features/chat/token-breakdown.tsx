import type { CacheCount, TurnCost } from '@yoke/contracts';
import { cn } from '@yoke/ui';
import { formatCount, formatUsd, tokensIn, totalTokens } from '../usage/amounts.ts';

const NOT_REPORTED = 'not reported';

/** What one turn used, as far as its harness said so. Without a cost it said nothing. */
export function TokenBreakdown({ cost }: { cost: TurnCost | undefined }) {
  const cached = (name: CacheCount) =>
    !cost || cost.unreported?.includes(name) ? NOT_REPORTED : formatCount(cost[name]);
  return (
    <div className="grid gap-2">
      <dl aria-label="Tokens of this turn" className="grid gap-1">
        <Row name="Input tokens" value={cost ? formatCount(tokensIn(cost)) : NOT_REPORTED} />
        <Row part name="read from the cache" value={cached('cacheReadTokens')} />
        <Row part name="written to the cache" value={cached('cacheWriteTokens')} />
        <Row name="Output tokens" value={cost ? formatCount(cost.outputTokens) : NOT_REPORTED} />
        <Row name="Total" value={cost ? formatCount(totalTokens(cost)) : NOT_REPORTED} />
        {/* Only an API key costs money. For a subscription it must not look like that. */}
        {cost && cost.costMicros !== null && (
          <Row name={cost.billed ? 'Cost' : 'At list price, not paid'} value={formatUsd(cost.costMicros)} />
        )}
      </dl>
      {cost?.partial && (
        <p className="text-muted-foreground">
          The turn was cut off before the harness reported everything. The real amounts can be higher.
        </p>
      )}
    </div>
  );
}

/** `part`: of the row above that is not one. */
function Row({ name, value, part = false }: { name: string; value: string; part?: boolean }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className={cn('text-muted-foreground', part && 'pl-3')}>{name}</dt>{' '}
      <dd className={cn('tabular-nums', value === NOT_REPORTED && 'text-muted-foreground')}>{value}</dd>
    </div>
  );
}
