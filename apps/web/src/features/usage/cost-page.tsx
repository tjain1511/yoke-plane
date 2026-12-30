import type { HarnessAccountMode, TokenReport, UsageReport } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Alert, EmptyState, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@yoke/ui';
import { Coins } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import type { UsageFilter } from '../../api/governance.ts';
import { useUsage } from '../../api/governance-queries.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { SubscriptionLimits } from './account-limits.tsx';
import { formatCount, formatTokens, formatUsd, partialText, tokensIn, totalTokens } from './amounts.ts';
import { chartData } from './chart-data.ts';
import { CostChart } from './cost-chart.tsx';

type Filter = Omit<UsageFilter, 'accountMode'>;
type Amount = 'costMicros' | 'listPriceMicros';

/** What models cost: money for API keys, and tokens for subscriptions, which cost the same however much is used. */
export function CostSections({ filter, column }: { filter: Filter; column: string }) {
  const { access } = useOrg();
  return (
    <div className="grid grid-cols-1 gap-10">
      <CostSection
        {...{ filter, column }}
        mode="api_key"
        title="API keys"
        text="What the vendors charge for the tokens of these turns, as far as the harness or your price list says. An invoice can differ."
        amount="costMicros"
        amountName="Cost"
      />
      <CostSection
        {...{ filter, column }}
        mode="subscription_stored"
        title="Subscriptions"
        text="A plan has a fixed price, so none of this was spent. The amounts are what the same tokens would have cost with an API key."
        amount="listPriceMicros"
        amountName="Equivalent at list price"
      />
      {access.useHarnessAccounts && <SubscriptionLimits owner={filter.owner} />}
    </div>
  );
}

interface CostSectionProps {
  filter: Filter;
  /** What the rows are, for example "Person". */
  column: string;
  mode: HarnessAccountMode;
  title: string;
  text: string;
  amount: Amount;
  amountName: string;
}

function CostSection({ filter, mode, title, text, ...shown }: CostSectionProps) {
  const { slug } = useOrg();
  const usage = useUsage(slug, { ...filter, accountMode: mode });
  return (
    <section aria-label={title} className="grid grid-cols-1 gap-4">
      <div className="grid gap-1">
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="max-w-prose text-sm text-muted-foreground">{text}</p>
      </div>
      <Loaded query={usage} failure="The costs could not be loaded">
        {(report) =>
          report.tokens.total.turns === 0 ? (
            <EmptyState
              headingAs="h3"
              icon={Coins}
              title={mode === 'api_key' ? 'No turn used an API key' : 'No turn used a subscription'}
              description="Turns are counted here when they end."
            />
          ) : (
            <CostReport report={report} title={title} {...shown} />
          )
        }
      </Loaded>
    </section>
  );
}

/** What a group is called. Harnesses are the only ones with a name of ours. */
function labelOf(
  { groupBy }: UsageReport,
  { key, label }: Pick<TokenReport['rows'][number], 'key' | 'label'>,
) {
  if (key === null) return groupBy === 'model' ? 'Model not named' : 'No account';
  return groupBy === 'harness'
    ? ((HARNESS_NAMES as Record<string, string>)[key] ?? label ?? key)
    : (label ?? key);
}

function CostReport({
  report,
  title,
  column,
  amount,
  amountName,
}: Pick<CostSectionProps, 'title' | 'column' | 'amount' | 'amountName'> & { report: UsageReport }) {
  const { tokens, from, to } = report;
  const { total } = tokens;
  const rows = useMemo(
    () =>
      report.tokens.rows
        .map((row) => ({ ...row, label: labelOf(report, row) }))
        .sort((a, b) => b[amount] - a[amount] || totalTokens(b) - totalTokens(a)),
    [report, amount],
  );
  const chart = useMemo(
    () => chartData(tokens, rows, amount, { from, to }),
    [tokens, rows, amount, from, to],
  );
  const numeric = 'text-right whitespace-nowrap tabular-nums';
  return (
    <div className="grid grid-cols-1 gap-4">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <Fact name={amountName} value={formatUsd(total[amount])} />
        <Fact name="Tokens" value={formatTokens(totalTokens(total))} />
        <Fact name="Turns" value={formatCount(total.turns)} />
      </dl>
      {total.unpricedTurns > 0 && <Unpriced tokens={tokens} />}
      {total.partialTurns > 0 && (
        <p className="max-w-prose text-xs text-muted-foreground">{partialText(total.partialTurns)}</p>
      )}
      {chart.series.length > 0 && <CostChart data={chart} title={`${amountName} by day, in UTC`} />}
      <Table label={`${title} by ${column.toLowerCase()}`}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{column}</TableHead>
            <TableHead scope="col" className="text-right">
              {amountName}
            </TableHead>
            <TableHead scope="col" className="text-right">
              Tokens in
            </TableHead>
            <TableHead scope="col" className="text-right">
              From cache
            </TableHead>
            <TableHead scope="col" className="text-right">
              Tokens out
            </TableHead>
            <TableHead scope="col" className="text-right">
              Turns
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.key}>
              <TableCell className="min-w-32 font-medium wrap-anywhere">{row.label}</TableCell>
              <TableCell label={amountName} className={numeric}>
                {amountText(row, amount)}
              </TableCell>
              <TableCell label="Tokens in" className={numeric}>
                {formatTokens(tokensIn(row))}
              </TableCell>
              <TableCell label="From cache" className={numeric}>
                {formatTokens(row.cacheReadTokens)}
              </TableCell>
              <TableCell label="Tokens out" className={numeric}>
                {formatTokens(row.outputTokens)}
              </TableCell>
              <TableCell label="Turns" className={numeric}>
                {formatCount(row.turns)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** A sum that misses turns must not look like all of it. */
function amountText(row: TokenReport['rows'][number], amount: Amount): string {
  if (row.unpricedTurns === 0 && row.partialTurns === 0) return formatUsd(row[amount]);
  return row[amount] === 0 && row.unpricedTurns > 0 ? 'No price' : `at least ${formatUsd(row[amount])}`;
}

function Fact({ name, value }: { name: string; value: ReactNode }) {
  return (
    <div className="grid content-start gap-0.5">
      <dt className="text-xs text-muted-foreground">{name}</dt>
      <dd className="text-xl font-semibold">{value}</dd>
    </div>
  );
}

const names = new Intl.ListFormat('en', { type: 'conjunction' });

function Unpriced({ tokens: { total, unpricedModels } }: { tokens: TokenReport }) {
  const { slug, access } = useOrg();
  const { unpricedTurns: turns } = total;
  return (
    <Alert
      variant="warning"
      title={`${turns === 1 ? '1 turn has' : `${formatCount(turns)} turns have`} no price, so the sums are too low`}
    >
      {unpricedModels.length > 0
        ? `There is no price for ${names.format(unpricedModels)}. `
        : 'The harness did not say which model it used. '}
      {access.manageSettings ? (
        <>
          Prices are in{' '}
          <Link
            to="/o/$orgSlug/settings/rules"
            params={{ orgSlug: slug }}
            className="rounded-sm underline underline-offset-4 hover:text-foreground"
          >
            Rules and limits
          </Link>
          , under “Model prices”. A price that you add also counts for these turns.
        </>
      ) : (
        'An administrator can add prices.'
      )}
    </Alert>
  );
}
