import { z } from 'zod';
import { HarnessAccountMode } from './accounts.ts';
import { Id, Timestamp } from './common.ts';
import { TokenCounts } from './turn-usage.ts';

/** Machines belong to no model and to no account: grouped by those, only tokens have rows. */
export const UsageGroupBy = z.enum(['user', 'project', 'profile', 'harness', 'model', 'account']);
export type UsageGroupBy = z.infer<typeof UsageGroupBy>;

/** Without `from`: since the start of the calendar month (UTC). Without `to`: until now. */
export const UsageQuery = z
  .strictObject({
    from: Timestamp.optional(),
    to: Timestamp.optional(),
    groupBy: UsageGroupBy.default('user'),
    /** `me`: only the caller's own sessions. `all` needs the `usage.read` permission. */
    owner: z.enum(['me', 'all']).default('me'),
    /** Only tokens of turns with such an account. Machine time has none, and is not filtered. */
    accountMode: HarnessAccountMode.optional(),
  })
  .refine(({ from, to }) => !from || !to || Date.parse(from) < Date.parse(to), {
    path: ['to'],
    error: 'must be after `from`',
  });
export type UsageQuery = z.infer<typeof UsageQuery>;

export const UsageRow = z.object({
  /** The id of the user, project or profile, or the name of the harness. */
  key: z.string(),
  label: z.string(),
  /** From when a machine is ordered until it is gone, without the time it was paused. */
  runningSeconds: z.number().min(0),
  pausedSeconds: z.number().min(0),
  machines: z.number().int().min(0),
  turns: z.number().int().min(0),
  /**
   * Running time at the rate in `usage.hourlyRateMicros`. An estimate, not what a provider charges.
   * Null when a profile that was used has no rate.
   */
  estimatedCostMicros: z.number().int().min(0).nullable(),
});
export type UsageRow = z.infer<typeof UsageRow>;

const Micros = z.number().int().min(0);

/** Tokens, and money only where there was some. */
export const TokenUsage = TokenCounts.extend({
  turns: z.number().int().min(0),
  /** Spent with API keys, in millionths of a US dollar, without `unpricedTurns`. */
  costMicros: Micros,
  /**
   * What the tokens of subscriptions, and of turns without an account, would have cost at the list
   * price. Nobody pays it.
   */
  listPriceMicros: Micros,
  /** Turns that used a model without a price, so that both amounts are too low. */
  unpricedTurns: z.number().int().min(0),
  /** Turns that ended without a final report. They are in the sums with what was known by then. */
  partialTurns: z.number().int().min(0),
});
export type TokenUsage = z.infer<typeof TokenUsage>;

export const TokenUsageRow = TokenUsage.extend({
  /** Like the key of `UsageRow`. Null: no account, or a model that the harness did not name. */
  key: z.string().nullable(),
  label: z.string().nullable(),
});
export type TokenUsageRow = z.infer<typeof TokenUsageRow>;

/** What the turns of a period used, counted when they end. */
export const TokenReport = z.object({
  total: TokenUsage,
  rows: z.array(TokenUsageRow),
  /** One item for each day (UTC) and row that has any. Oldest first. */
  days: z.array(
    z.object({
      date: z.iso.date(),
      key: z.string().nullable(),
      tokens: z.number().int().min(0),
      costMicros: Micros,
      listPriceMicros: Micros,
    }),
  ),
  /** The models without a price that were used, as their harness names them. */
  unpricedModels: z.array(z.string()),
});
export type TokenReport = z.infer<typeof TokenReport>;

/** What one session used so far, by model. */
export const SessionUsage = z.object({ total: TokenUsage, models: z.array(TokenUsageRow) });
export type SessionUsage = z.infer<typeof SessionUsage>;

/** Whose money a budget is about: everybody's, that of one project, or that of one person. */
export const BudgetScope = z.enum(['organization', 'project', 'user']);
export type BudgetScope = z.infer<typeof BudgetScope>;

/** `exceeded`: no turn that costs money starts any more. */
export const BudgetLevel = z.enum(['ok', 'warning', 'exceeded']);
export type BudgetLevel = z.infer<typeof BudgetLevel>;

/** A limit on what turns with API keys may cost in a calendar month (UTC), and what they cost so far. */
export const CostBudget = z.object({
  scope: BudgetScope,
  /** Of the organization, the project or the person. */
  id: Id,
  /** The name of the project. Null for the others, whom the reader knows. */
  label: z.string().nullable(),
  limitMicros: Micros,
  usedMicros: Micros,
  level: BudgetLevel,
  resetsAt: Timestamp,
  /** Turns whose cost is not known, so that more was spent than `usedMicros`. */
  unpricedTurns: z.number().int().min(0),
});
export type CostBudget = z.infer<typeof CostBudget>;

export const UsageReport = z.object({
  from: Timestamp,
  to: Timestamp,
  groupBy: UsageGroupBy,
  owner: z.enum(['me', 'all']),
  /** Machines. Empty when grouped by model or account. */
  rows: z.array(UsageRow),
  tokens: TokenReport,
  /** The organization's budget for this calendar month (UTC). Paused machines do not use it up. */
  budget: z.object({
    monthlyMachineHours: z.number().nullable(),
    usedMachineHours: z.number().min(0),
    exceeded: z.boolean(),
  }),
  /**
   * The limits on money that are set, for this calendar month whatever the period. The caller's own is
   * for everybody, those of the organization and its projects need `usage.read`.
   */
  costBudgets: z.array(CostBudget),
  /**
   * Sessions that hold a machine or have a turn waiting or running, at this moment and whatever the
   * period: the numbers that the quotas compare.
   */
  busySessions: z.object({
    organization: z.number().int().min(0),
    /** The caller's own, also with `owner=all`. */
    caller: z.number().int().min(0),
  }),
});
export type UsageReport = z.infer<typeof UsageReport>;
