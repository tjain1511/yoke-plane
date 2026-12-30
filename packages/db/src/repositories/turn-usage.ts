import type {
  HarnessAccountMode,
  ModelUsage,
  TokenCounts,
  TurnCost,
  TurnUsage,
  UsageGroupBy,
} from '@yoke/contracts';
import { type Cost, costOfUsage, mergeModelUsage, resolveSettings, turnCost } from '@yoke/domain';
import { sql } from 'kysely';
import type { TenantScope, Trx } from '../tenancy.ts';
import { newId, storableText } from '../values.ts';
import { listSettingLayers } from './settings.ts';
import type { Turn } from './turns.ts';
import { labelsOf, type UsagePeriod } from './usage.ts';

/** Records what a finished turn used, one item for each model. Once for each turn. */
export async function recordTurnUsage(
  trx: Trx,
  tenant: TenantScope,
  {
    turnId,
    parts,
    partial = false,
    now,
  }: { turnId: string; parts: readonly (ModelUsage & { cost: Cost })[]; partial?: boolean; now: Date },
): Promise<void> {
  if (parts.length === 0) return;
  const turn = await trx
    .selectFrom('turns as t')
    .innerJoin('sessions as s', 's.id', 't.session_id')
    .select([
      't.organization_id',
      't.id as turn_id',
      't.session_id',
      's.project_id',
      's.owner_user_id as user_id',
      's.harness',
      's.provider_profile_id',
      't.harness_account_id',
      't.account_mode',
    ])
    .where('t.organization_id', '=', tenant.organizationId)
    .where('t.id', '=', turnId)
    .executeTakeFirstOrThrow();
  await trx
    .insertInto('turn_model_usage')
    .values(
      parts.map(({ cost, ...part }) => ({
        ...turn,
        id: newId(),
        model: part.model === null ? null : storableText(part.model),
        input_tokens: part.inputTokens,
        cache_read_tokens: part.cacheReadTokens,
        cache_write_tokens: part.cacheWriteTokens,
        output_tokens: part.outputTokens,
        reasoning_tokens: part.reasoningTokens,
        cost_micros: cost.micros,
        cost_source: cost.source,
        ended_at: now,
        partial,
      })),
    )
    .execute();
}

/** What its harness said last about a turn that still ran. */
async function usageSoFar(trx: Trx, tenant: TenantScope, turnId: string): Promise<TurnUsage | undefined> {
  const row = await trx
    .selectFrom('events')
    .select('payload')
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .where('type', '=', 'turn.usage')
    .orderBy('seq', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.payload.type === 'turn.usage' ? row.payload.modelUsage : undefined;
}

/**
 * Records what a turn used when it ends, at the prices of now unless the harness says what it cost, and
 * returns the sum. Without a final report it is what the harness said on the way. Whoever ends the turn
 * calls this once, in the same transaction, so nothing is counted twice: a report that comes later finds the
 * turn finished and is dropped.
 */
export async function recordTurnCost(
  trx: Trx,
  tenant: TenantScope,
  {
    turn,
    reported,
    now,
  }: { turn: Pick<Turn, 'id' | 'account'>; reported?: TurnUsage | undefined; now: Date },
): Promise<TurnCost | undefined> {
  const partial = reported === undefined || reported.length === 0;
  const usage = partial ? await usageSoFar(trx, tenant, turn.id) : reported;
  if (usage === undefined || usage.length === 0) return undefined;
  const parts = mergeModelUsage(usage);
  const prices = parts.some(({ reportedCostMicros }) => reportedCostMicros === null)
    ? resolveSettings(await listSettingLayers(trx, tenant))['usage.modelPrices'].value
    : {};
  const priced = parts.map((part) => ({ ...part, cost: costOfUsage(part, prices) }));
  await recordTurnUsage(trx, tenant, { turnId: turn.id, parts: priced, partial, now });
  return { ...turnCost(priced, turn.account?.mode === 'api_key'), ...(partial && { partial }) };
}

export interface TokenFilter {
  /** Without it, from the beginning. */
  period?: UsagePeriod | undefined;
  projectId?: string | undefined;
  userId?: string | undefined;
  sessionId?: string | undefined;
  accountMode?: HarnessAccountMode | undefined;
}

/** Tokens of one group on one day (UTC) and one model, which has one price. */
export interface TokenLine extends TokenCounts {
  key: string | null;
  /** Like `2026-12-29`. */
  date: string;
  model: string | null;
  /** Whether they were paid for: used with an API key. */
  billed: boolean;
  /** Whether they had a price when they were used. `costMicros` is 0 otherwise. */
  priced: boolean;
  costMicros: number;
}

const KEYS: Record<UsageGroupBy, string> = {
  user: 'user_id',
  project: 'project_id',
  profile: 'provider_profile_id',
  harness: 'harness',
  model: 'model',
  account: 'harness_account_id',
};

const matching = (
  tenant: TenantScope,
  { period, projectId, userId, sessionId, accountMode }: TokenFilter,
) => sql`
  organization_id = ${tenant.organizationId}
  ${period ? sql`and ended_at >= ${period.from} and ended_at < ${period.to}` : sql``}
  ${projectId === undefined ? sql`` : sql`and project_id = ${projectId}`}
  ${userId === undefined ? sql`` : sql`and user_id = ${userId}`}
  ${sessionId === undefined ? sql`` : sql`and session_id = ${sessionId}`}
  ${accountMode === undefined ? sql`` : sql`and account_mode = ${accountMode}`}`;

/** Oldest day first. */
export async function listTokenUsage(
  trx: Trx,
  tenant: TenantScope,
  groupBy: UsageGroupBy,
  filter: TokenFilter,
): Promise<TokenLine[]> {
  const { rows } = await sql<TokenLine>`
    select ${sql.raw(KEYS[groupBy])}::text as key,
      to_char(ended_at at time zone 'UTC', 'YYYY-MM-DD') as date,
      model, coalesce(account_mode = 'api_key', false) as billed, cost_source <> 'none' as priced,
      sum(input_tokens)::int8 as "inputTokens",
      sum(cache_read_tokens)::int8 as "cacheReadTokens",
      sum(cache_write_tokens)::int8 as "cacheWriteTokens",
      sum(output_tokens)::int8 as "outputTokens",
      sum(reasoning_tokens)::int8 as "reasoningTokens",
      coalesce(sum(cost_micros), 0)::int8 as "costMicros"
    from turn_model_usage where ${matching(tenant, filter)}
    group by 1, 2, 3, 4, 5 order by 2, 1, 3, 4, 5`.execute(trx);
  return rows;
}

export interface TurnCounts {
  turns: number;
  /** Turns that used one of `unpriced`, without a price at the time. */
  unpricedTurns: number;
  /** Turns that ended without a final report. */
  partialTurns: number;
}

/**
 * Turns of every group and of all together. Counted apart from the tokens, because a turn with two models
 * is still one.
 */
export async function countTokenTurns(
  trx: Trx,
  tenant: TenantScope,
  groupBy: UsageGroupBy,
  { unpriced, ...filter }: TokenFilter & { unpriced: readonly (string | null)[] },
): Promise<{ total: TurnCounts; groups: Map<string | null, TurnCounts> }> {
  const key = sql.raw(KEYS[groupBy]);
  const names = unpriced.filter((model) => model !== null);
  const { rows } = await sql<TurnCounts & { key: string | null; isTotal: boolean }>`
    select ${key}::text as key, grouping(${key}) = 1 as "isTotal",
      count(distinct turn_id)::integer as turns,
      count(distinct turn_id) filter (where cost_source = 'none' and (
        model = any(${names}::text[]) or (model is null and ${unpriced.includes(null)})
      ))::integer as "unpricedTurns",
      count(distinct turn_id) filter (where partial)::integer as "partialTurns"
    from turn_model_usage where ${matching(tenant, filter)}
    group by grouping sets ((${key}), ())`.execute(trx);
  const counts = ({ turns, unpricedTurns, partialTurns }: TurnCounts): TurnCounts => ({
    turns,
    unpricedTurns,
    partialTurns,
  });
  const total = rows.find(({ isTotal }) => isTotal);
  return {
    total: total ? counts(total) : { turns: 0, unpricedTurns: 0, partialTurns: 0 },
    groups: new Map(rows.filter(({ isTotal }) => !isTotal).map((row) => [row.key, counts(row)])),
  };
}

/** Names for the keys of `listTokenUsage`. A model and a harness are their own. */
export const labelsOfTokens = (
  trx: Trx,
  tenant: TenantScope,
  groupBy: UsageGroupBy,
  lines: readonly { key: string | null }[],
): Promise<Map<string, string>> =>
  labelsOf(trx, tenant, groupBy, [...new Set(lines.flatMap(({ key }) => (key === null ? [] : [key])))]);

/** Tokens of turns that each account ended since a time, all kinds together. */
export async function sumAccountTokens(
  trx: Trx,
  tenant: TenantScope,
  { accountIds, since }: { accountIds: readonly string[]; since: Date },
): Promise<Map<string, number>> {
  if (accountIds.length === 0) return new Map();
  const { rows } = await sql<{ id: string; tokens: number }>`
    select harness_account_id as id,
      sum(input_tokens + cache_read_tokens + cache_write_tokens + output_tokens)::int8 as tokens
    from turn_model_usage
    where organization_id = ${tenant.organizationId}
      and harness_account_id = any(${[...accountIds]}::uuid[]) and ended_at >= ${since}
    group by 1`.execute(trx);
  return new Map(rows.map(({ id, tokens }) => [id, tokens]));
}
