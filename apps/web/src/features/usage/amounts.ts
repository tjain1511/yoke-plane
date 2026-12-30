import type { TokenCounts } from '@yoke/contracts';

const cents = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const small = new Intl.NumberFormat('en-US', {
  ...{ style: 'currency', currency: 'USD' },
  ...{ minimumFractionDigits: 2, maximumFractionDigits: 4 },
});

/** US dollars, because the vendors price their models in them. Less than a cent is not nothing. */
export function formatUsd(micros: number): string {
  const dollars = micros / 1_000_000;
  if (dollars >= 0.01 || dollars === 0) return cents.format(dollars);
  return dollars < 0.0001 ? 'under $0.0001' : small.format(dollars);
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('en');
/** "12.3K". Use `formatCount` where there is room. */
export const formatTokens = (count: number) => compact.format(count);
export const formatCount = (count: number) => full.format(count);

/** What went into a model, from a cache or not. */
export const tokensIn = ({ inputTokens, cacheReadTokens, cacheWriteTokens }: TokenCounts) =>
  inputTokens + cacheReadTokens + cacheWriteTokens;
export const totalTokens = (tokens: TokenCounts) => tokensIn(tokens) + tokens.outputTokens;

/** For turns that ended without a final report of their harness. */
export const partialText = (turns: number) =>
  `${turns === 1 ? '1 turn was' : `${formatCount(turns)} turns were`} cut off before the harness reported everything. What it said until then is counted, so the real amounts can be higher.`;

export const LIST_PRICE_NOTE = 'at list price';
