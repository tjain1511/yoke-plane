import type { LimitHit, LimitWindow, ModelUsage, PlanLimits } from '@yoke/contracts';
import { z } from 'zod';
import { cacheCounts, count, isoTime, percent } from '../cli/numbers.ts';

const Window = z.object({
  usedPercent: z.number(),
  windowDurationMins: z.number().nullish(),
  resetsAt: z.number().nullish(),
});
const Snapshot = z.object({
  limitId: z.string().nullish(),
  limitName: z.string().nullish(),
  primary: Window.nullish(),
  secondary: Window.nullish(),
  planType: z.string().nullish(),
});
export type Snapshot = z.infer<typeof Snapshot>;

/** `account/rateLimits/updated`, from the headers of a response. Only of the limit that the model has. */
export const LimitsUpdated = z.object({ rateLimits: Snapshot });
/** The answer to `account/rateLimits/read`: all of them, and the plan. */
export const LimitsRead = z.object({
  rateLimits: Snapshot,
  rateLimitsByLimitId: z.record(z.string(), Snapshot).nullish(),
});

/** The limit of the plan itself. Others are for single models. */
const PLAN_LIMIT = 'codex';

function windowsOf(snapshot: Snapshot): LimitWindow[] {
  const limit = snapshot.limitId ?? PLAN_LIMIT;
  return (['primary', 'secondary'] as const).flatMap((position) => {
    const window = snapshot[position];
    if (!window) return [];
    const minutes = window.windowDurationMins ? Math.round(window.windowDurationMins) : null;
    return {
      id: `${limit}/${minutes === null ? position : String(minutes)}`,
      scope: limit === PLAN_LIMIT ? null : (snapshot.limitName ?? limit),
      minutes,
      usedPercent: percent(window.usedPercent),
      resetsAt: isoTime(window.resetsAt),
    };
  });
}

/** Puts together what the updates and the one answer of a turn say. */
export class CodexLimits {
  readonly #windows = new Map<string, LimitWindow>();
  #plan: string | null = null;

  add(...snapshots: readonly Snapshot[]): PlanLimits {
    for (const snapshot of snapshots) {
      for (const window of windowsOf(snapshot)) this.#windows.set(window.id, window);
      const { planType } = snapshot;
      if (planType && planType !== 'unknown') this.#plan = planType;
    }
    return { plan: this.#plan, windows: [...this.#windows.values()] };
  }

  /** The window that is used up. Of several the one that takes longest, because all have to reset. */
  hit(): LimitHit {
    const [full] = [...this.#windows.values()]
      .filter(({ usedPercent }) => usedPercent !== null && usedPercent >= 100)
      .sort((a, b) => (b.resetsAt ?? '').localeCompare(a.resetsAt ?? ''));
    return full
      ? { window: full.id, minutes: full.minutes, resetsAt: full.resetsAt }
      : { window: null, minutes: null, resetsAt: null };
  }
}

/** What Codex says when the plan is used up, and when a key or its organization may not spend more. */
const LIMIT_ERRORS: ReadonlySet<unknown> = new Set([
  'usageLimitExceeded',
  'rateLimitExceeded',
  'apiKeySpendLimitExceeded',
  'projectSpendLimitExceeded',
  'organizationSpendLimitExceeded',
  'gatewaySpendLimitExceeded',
]);
export const isLimitError = (info: unknown): boolean => LIMIT_ERRORS.has(info);

const Tokens = z.object({
  totalTokens: z.number().int().nonnegative().optional().catch(undefined),
  /** With what came from the cache or went into it. */
  inputTokens: z.number(),
  cachedInputTokens: z.number(),
  /** Not said by every version. */
  cacheWriteInputTokens: z.number().optional(),
  outputTokens: z.number(),
  reasoningOutputTokens: z.number(),
});
type Tokens = z.infer<typeof Tokens>;
export const TokensUpdated = z.object({
  threadId: z.string(),
  turnId: z.string().optional(),
  tokenUsage: z.object({ total: Tokens, last: Tokens }),
});
type TokensUpdated = z.infer<typeof TokensUpdated>;

const subtract = (a: Tokens, b: Tokens): Omit<Tokens, 'totalTokens'> => ({
  inputTokens: a.inputTokens - b.inputTokens,
  cachedInputTokens: a.cachedInputTokens - b.cachedInputTokens,
  cacheWriteInputTokens:
    a.cacheWriteInputTokens === undefined
      ? undefined
      : a.cacheWriteInputTokens - (b.cacheWriteInputTokens ?? 0),
  outputTokens: a.outputTokens - b.outputTokens,
  reasoningOutputTokens: a.reasoningOutputTokens - b.reasoningOutputTokens,
});

/**
 * The share of this turn in the totals of a thread. A resumed thread first repeats the numbers of its last
 * turn, which is where this one starts.
 */
export class ThreadTokens {
  /** The turn that runs, once it is known. */
  turnId: string | undefined;
  #before: Tokens | undefined;
  #used: Tokens | undefined;
  #total: Tokens | undefined;
  /** Of models that the thread had before. */
  readonly #earlier: ModelUsage[] = [];

  /** The thread goes on with another model than `model`. */
  changes(model: string | null): void {
    this.#earlier.push(...this.#usage(model));
    if (this.#total) this.#before = this.#total;
    this.#used = undefined;
  }

  update({ turnId, tokenUsage: { total, last } }: TokensUpdated, resumed: boolean): void {
    if (turnId !== undefined && (this.turnId === undefined ? resumed : turnId !== this.turnId)) {
      this.#before = total;
      return;
    }
    this.#total = total;
    this.#before ??= subtract(total, last);
    this.#used = subtract(total, this.#before);
  }

  usage(model: string | null): ModelUsage[] {
    return [...this.#earlier, ...this.#usage(model)];
  }

  #usage(model: string | null): ModelUsage[] {
    if (!this.#used) return [];
    const { inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens, reasoningOutputTokens } =
      this.#used;
    return [
      {
        model,
        inputTokens: count(inputTokens - cachedInputTokens - (cacheWriteInputTokens ?? 0)),
        ...cacheCounts({ cacheReadTokens: cachedInputTokens, cacheWriteTokens: cacheWriteInputTokens }),
        outputTokens: count(outputTokens),
        reasoningTokens: count(reasoningOutputTokens),
        reportedCostMicros: null,
      },
    ];
  }
}
