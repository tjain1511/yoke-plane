import { z } from 'zod';
import { Timestamp } from './common.ts';

const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** Tokens, each counted in exactly one of the first four. */
export const TokenCounts = z.object({
  /** Input that was neither read from nor written to a cache. */
  inputTokens: Count,
  cacheReadTokens: Count,
  cacheWriteTokens: Count,
  /** Everything the model wrote, its reasoning included. */
  outputTokens: Count,
  /** The part of `outputTokens` that was reasoning. 0 also when the harness does not say. */
  reasoningTokens: Count,
});
export type TokenCounts = z.infer<typeof TokenCounts>;

/** Counts that some harnesses do not have. */
export const CacheCount = z.enum(['cacheReadTokens', 'cacheWriteTokens']);
export type CacheCount = z.infer<typeof CacheCount>;
/** Those that the harness said nothing about. They are 0, which here does not mean that there were none. */
const Unreported = z.array(CacheCount).min(1).max(CacheCount.options.length).optional();

/** What one turn used of one model. A turn uses several when subagents have another one. */
export const ModelUsage = TokenCounts.extend({
  /** As the harness names it. Null when it does not say which model it was. */
  model: z.string().min(1).max(200).nullable(),
  /**
   * Millionths of a US dollar at the vendor's list price, when the harness itself says so. For this turn
   * only, also in a resumed session.
   */
  reportedCostMicros: Count.nullable(),
  unreported: Unreported,
});
export type ModelUsage = z.infer<typeof ModelUsage>;

/** One item for each model. */
export const TurnUsage = z.array(ModelUsage).max(50);
export type TurnUsage = z.infer<typeof TurnUsage>;

/** One limit of a plan, over one stretch of time. */
export const LimitWindow = z.object({
  /** As the vendor names it, for example `five_hour`, or `codex/300` for a limit and its minutes. */
  id: z.string().min(1).max(200),
  /** The vendor's name for what the limit covers, when it is less than everything. */
  scope: z.string().max(200).nullable(),
  /** How long the window is. Null when it is not known. */
  minutes: z.number().int().positive().nullable(),
  /** Null when the vendor says no more than that it is running out. */
  usedPercent: z.number().min(0).max(1_000).nullable(),
  resetsAt: Timestamp.nullable(),
});
export type LimitWindow = z.infer<typeof LimitWindow>;

/** What is reported about the limits of a plan: by a CLI while it runs a turn, or by the vendor when asked. */
export const PlanLimits = z.object({
  /** Null when it is not said, which does not mean that it changed. */
  plan: z.string().min(1).max(100).nullable(),
  /** Windows that are missing are not known to have changed. */
  windows: z.array(LimitWindow).max(50),
});
export type PlanLimits = z.infer<typeof PlanLimits>;

/** The limit that ended a turn. All null: only that it was one. */
export const LimitHit = z.object({
  /** `id` of the window. */
  window: z.string().min(1).max(200).nullable(),
  minutes: z.number().int().positive().nullable(),
  resetsAt: Timestamp.nullable(),
});
export type LimitHit = z.infer<typeof LimitHit>;

/** Where the cost of something comes from. `none`: nobody knows its price. */
export const CostSource = z.enum(['reported', 'computed', 'none']);
export type CostSource = z.infer<typeof CostSource>;

/** What a finished turn used, over all of its models. */
export const TurnCost = TokenCounts.extend({
  /**
   * Whether tokens cost money: only with an API key. Otherwise `costMicros` is what they would have
   * cost at the list price, which nobody pays.
   */
  billed: z.boolean(),
  /** Millionths of a US dollar. Null when a model has no price. */
  costMicros: Count.nullable(),
  /** `computed` as soon as one part was. */
  costSource: CostSource,
  /** It ended without a final report. This is what was reported on the way, so it used at least that. */
  partial: z.literal(true).optional(),
  /** Of any of its models. */
  unreported: Unreported,
});
export type TurnCost = z.infer<typeof TurnCost>;
