import { type AccountLimits, type TokenReport, type TokenUsage, type UsageGroupBy } from '@yoke/contracts';
import {
  countTokenTurns,
  labelsOfTokens,
  listAccountLimits,
  listTokenUsage,
  sumAccountTokens,
  type TenantContext,
  type TenantScope,
  type TokenFilter,
  type TokenLine,
  type Trx,
  type TurnCounts,
} from '@yoke/db';
import { addTokens, costOf, NO_TOKENS, priceOf, type PriceTable } from '@yoke/domain';

const NO_TURNS: TurnCounts = { turns: 0, unpricedTurns: 0, partialTurns: 0 };
const NOTHING: TokenUsage = { ...NO_TOKENS, ...NO_TURNS, costMicros: 0, listPriceMicros: 0 };

type Amounts = Pick<TokenUsage, 'costMicros' | 'listPriceMicros'>;

/** Only what was used with an API key is money. */
const amountsOf = ({ billed }: TokenLine, micros: number): Amounts =>
  billed ? { costMicros: micros, listPriceMicros: 0 } : { costMicros: 0, listPriceMicros: micros };

const addAmounts = (a: Amounts, b: Amounts): Amounts => ({
  costMicros: a.costMicros + b.costMicros,
  listPriceMicros: a.listPriceMicros + b.listPriceMicros,
});

/**
 * Tokens and what they cost. A turn keeps the cost it ended with; one that had none then gets the price of
 * today, so that adding a missing price also fills in the past.
 */
export async function tokenReport(
  trx: Trx,
  ctx: TenantScope,
  groupBy: UsageGroupBy,
  filter: TokenFilter,
  prices: PriceTable,
): Promise<TokenReport> {
  const lines = await listTokenUsage(trx, ctx, groupBy, filter);
  const unpriced = new Set<string | null>();
  const rows = new Map<string | null, TokenUsage>();
  const days = new Map<string, TokenReport['days'][number]>();
  let total = NOTHING;
  for (const line of lines) {
    const price = line.priced ? null : priceOf(prices, line.model);
    if (!line.priced && !price) unpriced.add(line.model);
    const amounts = amountsOf(line, price ? costOf(line, price) : line.costMicros);
    const add = (before: TokenUsage): TokenUsage => ({
      ...before,
      ...addTokens(before, line),
      ...addAmounts(before, amounts),
    });
    rows.set(line.key, add(rows.get(line.key) ?? NOTHING));
    total = add(total);
    const dayKey = JSON.stringify([line.date, line.key]);
    const day = days.get(dayKey) ?? { date: line.date, key: line.key, tokens: 0, ...amountsOf(line, 0) };
    days.set(dayKey, {
      ...day,
      ...addAmounts(day, amounts),
      tokens:
        day.tokens + line.inputTokens + line.cacheReadTokens + line.cacheWriteTokens + line.outputTokens,
    });
  }
  const labels = await labelsOfTokens(trx, ctx, groupBy, lines);
  const counts = await countTokenTurns(trx, ctx, groupBy, { ...filter, unpriced: [...unpriced] });
  return {
    total: { ...total, ...counts.total },
    rows: [...rows].map(([key, usage]) => ({
      ...usage,
      ...(counts.groups.get(key) ?? NO_TURNS),
      key,
      label: key === null ? null : (labels.get(key) ?? key),
    })),
    days: [...days.values()],
    unpricedModels: [...unpriced].filter((model) => model !== null).sort(),
  };
}

/** The windows that subscriptions usually have, for accounts whose harness says nothing about them. */
const COUNTED_MINUTES = [300, 10_080];

export async function accountLimits(
  trx: Trx,
  ctx: TenantContext,
  { everybody, now }: { everybody: boolean; now: Date },
): Promise<AccountLimits[]> {
  const accounts = await listAccountLimits(trx, ctx, { everybody });
  const silent = accounts.filter(({ windows }) => windows.length === 0).map(({ account }) => account.id);
  const counted = new Map<string, AccountLimits['counted']>(silent.map((id) => [id, []]));
  for (const minutes of COUNTED_MINUTES) {
    const since = new Date(now.getTime() - minutes * 60_000);
    const sums = await sumAccountTokens(trx, ctx, { accountIds: silent, since });
    for (const [id, list] of counted) list.push({ minutes, tokens: sums.get(id) ?? 0 });
  }
  return accounts.map((account) => ({ ...account, counted: counted.get(account.account.id) ?? [] }));
}
