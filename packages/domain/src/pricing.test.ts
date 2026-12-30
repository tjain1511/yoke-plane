import { type ModelUsage, ModelPrice, SETTING_VALUES } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { costOf, costOfUsage, LIST_PRICES, mergeModelUsage, priceOf, turnCost } from './index.ts';

const price = (input: number, extra: Partial<ModelPrice> = {}): ModelPrice => ({
  ...{ input, cacheRead: null, cacheWrite: null, output: 0 },
  ...extra,
});
const usage = (extra: Partial<ModelUsage> = {}): ModelUsage => ({
  ...{ model: 'm', inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
  ...{ reasoningTokens: 0, reportedCostMicros: null },
  ...extra,
});

describe('the price of a model', () => {
  const table = { '*': price(1), 'gpt-*': price(2), 'GPT-6-*': price(3), 'gpt-6-sol': price(4) };

  it.each([
    ['gpt-6-sol', 4],
    ['GPT-6-Sol', 4],
    ['gpt-6-luna', 3],
    ['gpt-5', 2],
    ['claude', 1],
  ])('%s: the name itself, then the longest beginning', (model, expected) => {
    expect(priceOf(table, model)?.input).toBe(expected);
  });

  it('is unknown without a name or a row', () => {
    expect(priceOf(table, null)).toBeNull();
    expect(priceOf({ 'gpt-6': price(1) }, 'gpt-6.1')).toBeNull();
  });

  it('has defaults that the setting accepts', () => {
    expect(SETTING_VALUES['usage.modelPrices'].parse(LIST_PRICES)).toEqual(LIST_PRICES);
    expect(priceOf(LIST_PRICES, 'claude-haiku-5-5')).toBeNull();
    // As Antigravity names it.
    expect(priceOf(LIST_PRICES, 'gemini-helium-high')?.input).toBe(1_500_000);
    expect(priceOf(LIST_PRICES, 'gemini-3.8-flash-low')).toBeNull();
  });
});

describe('the cost of tokens', () => {
  it('matches what Claude Code reports for the same tokens', () => {
    const tokens = { inputTokens: 100, cacheReadTokens: 3_000, cacheWriteTokens: 2_000, outputTokens: 50 };
    const fable = priceOf(LIST_PRICES, 'claude-fable-5-2');
    expect(fable && costOf(tokens, fable)).toBe(23_400);
  });

  it('is rounded once, half up, and exact for large amounts', () => {
    const at = (inputTokens: number, input: number) => costOf(usage({ inputTokens }), price(input));
    expect(at(1, 499_999)).toBe(0);
    expect(at(1, 500_000)).toBe(1);
    // Each part alone would round to nothing.
    const parts = usage({ inputTokens: 1, cacheReadTokens: 1, cacheWriteTokens: 1, outputTokens: 1 });
    const thirds = { input: 300_000, cacheRead: 300_000, cacheWrite: 300_000, output: 300_000 };
    expect(costOf(parts, thirds)).toBe(1);
    expect(at(9_007_199_254_740_991, 1_000_000)).toBe(9_007_199_254_740_991);
  });

  it('takes the price of the input for a cache without its own', () => {
    const cached = usage({ cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 });
    expect(costOf(cached, price(7))).toBe(14);
    expect(costOf(cached, price(7, { cacheRead: 0, cacheWrite: 10 }))).toBe(10);
  });

  it('counts reasoning as output only', () => {
    expect(costOf(usage({ reasoningTokens: 1_000_000 }), price(5, { output: 5 }))).toBe(0);
  });
});

describe('the cost of a turn', () => {
  const table = { m: price(1_000_000) };
  const costs = (...parts: ModelUsage[]) =>
    turnCost(
      parts.map((part) => ({ ...part, cost: costOfUsage(part, table) })),
      true,
    );

  it('prefers what the harness says over the table', () => {
    const said = usage({ inputTokens: 10, reportedCostMicros: 3 });
    expect(costs(said)).toMatchObject({ costMicros: 3, costSource: 'reported' });
    expect(costs({ ...said, reportedCostMicros: 0 })).toMatchObject({
      costMicros: 0,
      costSource: 'reported',
    });
    expect(costs({ ...said, reportedCostMicros: null })).toMatchObject({
      costMicros: 10,
      costSource: 'computed',
    });
  });

  it('adds up models, and is unknown when one of them is', () => {
    const said = usage({ model: 'other', inputTokens: 1, outputTokens: 2, reportedCostMicros: 3 });
    const computed = usage({ inputTokens: 10 });
    expect(costs(said, computed)).toMatchObject({
      ...{ inputTokens: 11, outputTokens: 2, costMicros: 13, costSource: 'computed', billed: true },
    });
    const unknown = usage({ model: null, inputTokens: 5 });
    expect(costs(said, unknown)).toMatchObject({ inputTokens: 6, costMicros: null, costSource: 'none' });
  });

  it('says what a harness did not report about any part', () => {
    const silent = usage({ model: null, unreported: ['cacheWriteTokens'] });
    expect(costs(usage(), silent)).toMatchObject({ unreported: ['cacheWriteTokens'] });
    expect(costs(usage())).not.toHaveProperty('unreported');
    const joined = mergeModelUsage([silent, usage({ model: null, unreported: ['cacheReadTokens'] })]);
    expect(joined).toMatchObject([{ unreported: ['cacheWriteTokens', 'cacheReadTokens'] }]);
  });

  it('joins what is about the same model', () => {
    const [joined, ...others] = mergeModelUsage([
      usage({ inputTokens: 1, reportedCostMicros: 2 }),
      usage({ inputTokens: 3, reportedCostMicros: 4 }),
      usage({ model: null }),
      usage({ model: null, reportedCostMicros: 1 }),
    ]);
    expect(joined).toMatchObject({ model: 'm', inputTokens: 4, reportedCostMicros: 6 });
    expect(others).toMatchObject([{ model: null, reportedCostMicros: null }]);
  });
});
