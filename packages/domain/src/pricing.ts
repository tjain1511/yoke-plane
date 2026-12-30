import type { CacheCount, CostSource, ModelPrice, ModelUsage, TokenCounts, TurnCost } from '@yoke/contracts';

export type PriceTable = Readonly<Record<string, ModelPrice>>;

const usd = (input: number, cacheRead: number, cacheWrite: number | null, output: number): ModelPrice => {
  const micros = (amount: number) => Math.round(amount * 1_000_000);
  return {
    input: micros(input),
    cacheRead: micros(cacheRead),
    cacheWrite: cacheWrite === null ? null : micros(cacheWrite),
    output: micros(output),
  };
};

/**
 * List prices in US dollars for a million tokens, read on 2026-12-29 and 30 from the vendors' own pages:
 * https://platform.claude.com/docs/en/about-claude/pricing,
 * https://aistudio.google.com/docs/pricing and
 * https://developers.openai.com/api/docs/pricing (standard tier, prompts up to 272,000 tokens, which is
 * more than the context that Codex uses). Cache writes at the shorter lifetime, 5 and 30 minutes.
 *
 * Only what one row can say. Claude Haiku 5.5 costs more for prompts over 100,000 tokens, and the sum of a
 * turn does not tell how long its prompts were. The same goes for Gemini 3.1 Pro, and the Flash models
 * change their price in January 2027. Antigravity adds the effort to the names of Gemini.
 */
export const LIST_PRICES: PriceTable = {
  'claude-fable-5-2': usd(8, 0.2, 10, 40),
  'claude-opus-5-6': usd(4, 0.2, 5, 20),
  'claude-sonnet-5-6': usd(2, 0.1, 2.5, 10),
  'gpt-6.3-astra': usd(8, 0.4, 10, 40),
  'gpt-6.2-astra': usd(8, 0.4, 10, 40),
  'gpt-6.2-sol': usd(2, 0.1, 2.5, 10),
  'gpt-6.1-sol': usd(2, 0.1, 2.5, 10),
  'gpt-6.1-terra': usd(1, 0.05, 1.25, 5),
  'gpt-6-astra': usd(10, 1, 12.5, 50),
  'gpt-6-sol': usd(2, 0.2, 2.5, 10),
  'gpt-6-luna': usd(0.1, 0.01, 0.125, 0.5),
  'gpt-5.6-sol': usd(5, 0.5, 6.25, 30),
  'gpt-5.6-terra': usd(2, 0.2, 2.5, 12),
  'gpt-5.6-luna': usd(0.2, 0.02, 0.25, 1.2),
  'gpt-5.5': usd(5, 0.5, null, 30),
  'gemini-4-carbon*': usd(4, 0.2, null, 20),
  'gemini-4-neon*': usd(3, 0.15, null, 15),
  'gemini-4-hydrogen*': usd(1.5, 0.075, null, 7.5),
  'gemini-helium*': usd(1.5, 0.075, null, 7.5),
};

/** The price of a model: its own name first, then the longest beginning that fits. */
export function priceOf(table: PriceTable, model: string | null): ModelPrice | null {
  if (model === null) return null;
  const name = model.toLowerCase();
  let best: { length: number; price: ModelPrice } | undefined;
  for (const [pattern, price] of Object.entries(table)) {
    const wanted = pattern.toLowerCase();
    if (wanted === name) return price;
    const start = wanted.endsWith('*') ? wanted.slice(0, -1) : null;
    if (start !== null && name.startsWith(start) && start.length > (best?.length ?? -1)) {
      best = { length: start.length, price };
    }
  }
  return best?.price ?? null;
}

const MILLION = 1_000_000n;

/** Millionths of a US dollar, rounded half up once at the end. Exact for any amount of tokens. */
export function costOf(tokens: Omit<TokenCounts, 'reasoningTokens'>, price: ModelPrice): number {
  const parts: [number, number][] = [
    [tokens.inputTokens, price.input],
    [tokens.cacheReadTokens, price.cacheRead ?? price.input],
    [tokens.cacheWriteTokens, price.cacheWrite ?? price.input],
    // Reasoning is a part of the output.
    [tokens.outputTokens, price.output],
  ];
  const sum = parts.reduce((total, [count, rate]) => total + BigInt(count) * BigInt(rate), 0n);
  return Number((sum + MILLION / 2n) / MILLION);
}

export interface Cost {
  micros: number | null;
  source: CostSource;
}

/** What the harness says, else what the table says, else nothing. */
export function costOfUsage(usage: ModelUsage, table: PriceTable): Cost {
  if (usage.reportedCostMicros !== null) return { micros: usage.reportedCostMicros, source: 'reported' };
  const price = priceOf(table, usage.model);
  return price ? { micros: costOf(usage, price), source: 'computed' } : { micros: null, source: 'none' };
}

export const addTokens = (a: TokenCounts, b: TokenCounts): TokenCounts => ({
  inputTokens: a.inputTokens + b.inputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  reasoningTokens: a.reasoningTokens + b.reasoningTokens,
});

/** What is missing in one part is missing in the sum. */
function unreportedIn(parts: readonly Pick<ModelUsage, 'unreported'>[]): { unreported?: CacheCount[] } {
  const missing = new Set(parts.flatMap(({ unreported = [] }) => unreported));
  return missing.size > 0 ? { unreported: [...missing] } : {};
}

export const NO_TOKENS: TokenCounts = {
  inputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};

/** Joins what is about the same model. Null for a reported cost as soon as one part has none. */
export function mergeModelUsage(parts: readonly ModelUsage[]): ModelUsage[] {
  const models = new Map<string | null, ModelUsage>();
  for (const part of parts) {
    const before = models.get(part.model);
    models.set(
      part.model,
      before
        ? {
            model: part.model,
            ...addTokens(before, part),
            reportedCostMicros:
              before.reportedCostMicros === null || part.reportedCostMicros === null
                ? null
                : before.reportedCostMicros + part.reportedCostMicros,
            ...unreportedIn([before, part]),
          }
        : part,
    );
  }
  return [...models.values()];
}

/** A whole turn. One model without a price leaves it without a cost, because a part would look like all. */
export function turnCost(parts: readonly (ModelUsage & { cost: Cost })[], billed: boolean): TurnCost {
  const tokens = parts.reduce<TokenCounts>(addTokens, NO_TOKENS);
  const sources = parts.map(({ cost }) => cost.source);
  const costSource = sources.includes('none')
    ? 'none'
    : sources.includes('computed')
      ? 'computed'
      : 'reported';
  const costMicros =
    costSource === 'none' ? null : parts.reduce((total, { cost }) => total + (cost.micros ?? 0), 0);
  return { ...tokens, billed, costMicros, costSource, ...unreportedIn(parts) };
}
