import { CacheCount, type LimitHit, type LimitWindow, type ModelUsage } from '@yoke/contracts';
import { z } from 'zod';
import { cacheCounts, count, isoTime, percent } from '../cli/numbers.ts';

/**
 * What Claude Code passes on from the headers of the Messages API, for a subscription only. The windows of
 * single models are not among `unifiedWindows`; they appear when they run out.
 */
export const RateLimitInfo = z.object({
  status: z.string().optional(),
  rateLimitType: z.string().optional(),
  utilization: z.number().optional(),
  resetsAt: z.number().optional(),
  unifiedWindows: z
    .record(z.string(), z.object({ utilization: z.number().optional(), resetsAt: z.number().optional() }))
    .optional(),
});
export type RateLimitInfo = z.infer<typeof RateLimitInfo>;

const minutesOf = (id: string): number | null =>
  id === 'five_hour' ? 300 : id.startsWith('seven_day') ? 10_080 : null;

const SCOPES: Record<string, string> = {
  seven_day_opus: 'Opus',
  seven_day_sonnet: 'Sonnet',
  seven_day_overage_included: 'With extra usage',
  overage: 'Extra usage',
};

const toWindow = (id: string, used: number | undefined, resetsAt: number | undefined): LimitWindow => ({
  id,
  scope: SCOPES[id] ?? null,
  minutes: minutesOf(id),
  usedPercent: used === undefined ? null : percent(used * 100),
  resetsAt: isoTime(resetsAt),
});

export function limitWindows(info: RateLimitInfo): LimitWindow[] {
  const windows = Object.entries(info.unifiedWindows ?? {}).map(([id, { utilization, resetsAt }]) =>
    toWindow(id, utilization, resetsAt),
  );
  const { rateLimitType: type, status } = info;
  const used = info.utilization ?? (status === 'rejected' ? 1 : undefined);
  if (type !== undefined && used !== undefined && !windows.some(({ id }) => id === type)) {
    windows.push(toWindow(type, used, info.resetsAt));
  }
  return windows;
}

export const limitHit = ({ rateLimitType: type, resetsAt }: RateLimitInfo): LimitHit => ({
  window: type ?? null,
  minutes: type === undefined ? null : minutesOf(type),
  resetsAt: isoTime(resetsAt),
});

const Used = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadInputTokens: z.number().optional(),
  cacheCreationInputTokens: z.number().optional(),
  thinkingTokens: z.number().optional(),
  costUSD: z.number().optional(),
  /** `list` when Claude Code knows the price. Otherwise the cost is a guess. */
  costBasis: z.string().optional(),
});
/** What each model used since the last result, which is one turn. `modelUsage` covers a resumed session. */
export const UsageSinceLastResult = z.record(z.string(), Used);

export const usageOfModels = (models: z.infer<typeof UsageSinceLastResult>): ModelUsage[] =>
  Object.entries(models).map(([model, used]) => ({
    model,
    inputTokens: count(used.inputTokens),
    ...cacheCounts({
      cacheReadTokens: used.cacheReadInputTokens,
      cacheWriteTokens: used.cacheCreationInputTokens,
    }),
    outputTokens: count(used.outputTokens),
    reasoningTokens: count(used.thinkingTokens),
    reportedCostMicros:
      used.costBasis === 'list' && used.costUSD !== undefined ? count(used.costUSD * 1_000_000) : null,
  }));

/** What the API says about one message. The counts only grow while it is written. */
export const MessageTokens = z.record(z.string(), z.unknown());

const isMissing = ({ unreported = [] }: ModelUsage, name: CacheCount) => unreported.includes(name);
function missing(is: (name: CacheCount) => boolean): Pick<ModelUsage, 'unreported'> {
  const unreported = CacheCount.options.filter(is);
  return unreported.length > 0 ? { unreported } : {};
}

/** Adds up the messages of a turn while it runs, those of subagents too. */
export class RunningUsage {
  readonly #messages = new Map<string, ModelUsage>();
  /** The message that each agent is writing. A later part of it does not say its id. */
  readonly #open = new Map<string, string>();

  /** `agent` tells subagents, who write at the same time, from each other. */
  open(agent: string, id: string): void {
    this.#open.set(agent, id);
  }

  /** The same message is reported several times, by its parts and as a whole. */
  add(
    { agent, id = this.#open.get(agent) }: { agent: string; id?: string | undefined },
    model: string | null,
    raw: Record<string, unknown>,
  ): void {
    if (id === undefined) return;
    const [now] = usageOfTurn(raw, model);
    if (!now) return;
    const before = this.#messages.get(id) ?? now;
    // Its later parts repeat only some of the counts.
    const unreported = missing((name) => isMissing(before, name) && isMissing(now, name));
    this.#messages.set(id, {
      model: now.model ?? before.model,
      inputTokens: Math.max(before.inputTokens, now.inputTokens),
      cacheReadTokens: Math.max(before.cacheReadTokens, now.cacheReadTokens),
      cacheWriteTokens: Math.max(before.cacheWriteTokens, now.cacheWriteTokens),
      outputTokens: Math.max(before.outputTokens, now.outputTokens),
      reasoningTokens: 0,
      reportedCostMicros: null,
      ...unreported,
    });
  }

  /** By model. */
  total(): ModelUsage[] {
    return sumByModel([...this.#messages.values()]);
  }
}

export function sumByModel(parts: readonly ModelUsage[]): ModelUsage[] {
  const models = new Map<string | null, ModelUsage>();
  for (const part of parts) {
    const sum = models.get(part.model);
    if (!sum) {
      models.set(part.model, { ...part });
      continue;
    }
    sum.inputTokens += part.inputTokens;
    sum.cacheReadTokens += part.cacheReadTokens;
    sum.cacheWriteTokens += part.cacheWriteTokens;
    sum.outputTokens += part.outputTokens;
    sum.reasoningTokens += part.reasoningTokens;
    // A sum with a part that nobody knows the price of is not known either.
    sum.reportedCostMicros =
      sum.reportedCostMicros === null || part.reportedCostMicros === null
        ? null
        : sum.reportedCostMicros + part.reportedCostMicros;
    Object.assign(
      sum,
      missing((name) => isMissing(sum, name) || isMissing(part, name)),
    );
  }
  return [...models.values()];
}

export const isEmpty = ({ inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens }: ModelUsage) =>
  inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens === 0;

/** The main loop of this turn, from a CLI that does not report by model. Its cost would cover the session. */
export const usageOfTurn = (raw: Record<string, unknown>, model: string | null): ModelUsage[] => [
  {
    model,
    inputTokens: count(raw['input_tokens']),
    ...cacheCounts({
      cacheReadTokens: raw['cache_read_input_tokens'],
      cacheWriteTokens: raw['cache_creation_input_tokens'],
    }),
    outputTokens: count(raw['output_tokens']),
    reasoningTokens: 0,
    reportedCostMicros: null,
  },
];
