import type { BudgetScope, CostBudget, HarnessAccountMode } from '@yoke/contracts';
import {
  appendAudit,
  appendEvent,
  getHarnessAccount,
  listBudgetWarnings,
  listProjectEntries,
  listProjects,
  listSettingLayers,
  type TenantScope,
  type TokenFilter,
  type Trx,
  type Turn,
} from '@yoke/db';
import {
  checkCostBudget,
  COST_BUDGETS,
  describeCostRefusal,
  monthOf,
  type ResolvedSettings,
  resolveSettings,
} from '@yoke/domain';
import { ApiError } from './http/errors.ts';
import { refusedBy } from './settings.ts';
import { tokenReport } from './token-report.ts';

/** Whose budgets a turn uses up. */
interface Payer {
  projectId: string;
  ownerUserId: string;
}
type SessionBudget = Pick<CostBudget, 'scope' | 'limitMicros' | 'usedMicros' | 'level'> & {
  percent: number;
  resetsAt: Date;
};

const PAID: HarnessAccountMode = 'api_key';

/**
 * The budgets that are set for a session and what turns with API keys cost of them this month. The amounts
 * are those of the usage report, so what stops people is what they can look up.
 */
async function budgetsOf(
  trx: Trx,
  tenant: TenantScope,
  settings: ResolvedSettings,
  { projectId, ownerUserId, now }: Payer & { now: Date },
): Promise<SessionBudget[]> {
  const period = monthOf(now);
  const prices = settings['usage.modelPrices'].value;
  const whose: Record<BudgetScope, TokenFilter> = {
    organization: {},
    project: { projectId },
    user: { userId: ownerUserId },
  };
  const budgets: SessionBudget[] = [];
  for (const [scope, key] of COST_BUDGETS) {
    const { value: limitMicros } = settings[key];
    if (limitMicros === null) continue;
    const filter = { ...whose[scope], period, accountMode: PAID };
    const { costMicros: usedMicros } = (await tokenReport(trx, tenant, 'model', filter, prices)).total;
    const state = checkCostBudget(limitMicros, usedMicros);
    budgets.push({ scope, limitMicros, usedMicros, ...state, resetsAt: period.to });
  }
  return budgets;
}

/**
 * Refuses a turn that costs money when a budget is used up. A subscription costs the same however much it is
 * used, so its turns are never refused, and neither are those of a harness without an account.
 */
export async function requireCostBudget(
  trx: Trx,
  tenant: TenantScope,
  settings: ResolvedSettings,
  { accountId, ...payer }: Payer & { accountId: string | null | undefined; now: Date },
): Promise<void> {
  if (!accountId || COST_BUDGETS.every(([, key]) => settings[key].value === null)) return;
  if ((await getHarnessAccount(trx, tenant, accountId))?.mode !== PAID) return;
  const used = (await budgetsOf(trx, tenant, settings, payer)).find(({ level }) => level === 'exceeded');
  if (!used) return;
  const [, key] = COST_BUDGETS.find(([scope]) => scope === used.scope) ?? COST_BUDGETS[0];
  throw refusedBy('budget_exceeded', describeCostRefusal(used.scope, used.resetsAt), key, settings[key], {
    budget: used.scope,
    limit: used.limitMicros,
    resetsAt: used.resetsAt.toISOString(),
  });
}

/**
 * Asks again when a turn is about to be sent: messages that were accepted together may have used up a budget
 * since. Returns the error for the turn, or null when it may start.
 */
export async function refuseForCost(
  trx: Trx,
  tenant: TenantScope,
  settings: ResolvedSettings,
  {
    turnId,
    sessionId,
    ...query
  }: Parameters<typeof requireCostBudget>[3] & {
    turnId: string;
    sessionId: string;
  },
): Promise<string | null> {
  try {
    await requireCostBudget(trx, tenant, settings, query);
    return null;
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    await appendAudit(trx, tenant, {
      at: query.now,
      actorUserId: null,
      actorKind: 'system',
      action: 'turn.refused',
      targetType: 'session',
      targetId: sessionId,
      outcome: 'denied',
      detail: { turnId, reason: error.code, ...error.details },
    });
    return `The turn did not start: ${error.message} (${error.code})`;
  }
}

/** Tells a session, once for each level, that a turn it paid for left little or nothing of a budget. */
export async function warnOfBudgets(
  trx: Trx,
  tenant: TenantScope,
  { turn, projectId, ownerUserId, now }: Payer & { turn: Pick<Turn, 'id' | 'sessionId'>; now: Date },
): Promise<void> {
  const layers = await listSettingLayers(trx, tenant, { projectId, userId: ownerUserId });
  const budgets = await budgetsOf(trx, tenant, resolveSettings(layers), { projectId, ownerUserId, now });
  const { sessionId } = turn;
  const { to: resetsAt } = monthOf(now);
  if (budgets.every(({ level }) => level === 'ok')) return;
  const told = new Map(
    (await listBudgetWarnings(trx, tenant, { sessionId, resetsAt })).map(({ scope, level }) => [
      scope,
      level,
    ]),
  );
  for (const { scope, level, percent } of budgets) {
    if (level === 'ok' || told.get(scope) === level) continue;
    const event = { scope, level, percent, resetsAt: resetsAt.toISOString() } as const;
    await appendEvent(trx, tenant, {
      sessionId,
      event: { v: 1, type: 'budget.warning', turnId: turn.id, ...event },
    });
  }
}

/** Budgets with what is used of them, for the usage page. `everybody`: also those of others than `userId`. */
export async function listCostBudgets(
  trx: Trx,
  { organizationId, userId }: TenantScope & { userId: string },
  { everybody, now }: { everybody: boolean; now: Date },
): Promise<CostBudget[]> {
  const tenant = { organizationId };
  const period = monthOf(now);
  const layers = await listSettingLayers(trx, tenant, { userId });
  const settings = resolveSettings(layers);
  const prices = settings['usage.modelPrices'].value;
  const paid = { period, accountMode: PAID };
  const describe = (
    whose: Pick<CostBudget, 'scope' | 'id' | 'label'>,
    limitMicros: number | null,
    used: { costMicros: number; unpricedTurns: number } | undefined,
  ): CostBudget[] => {
    if (limitMicros === null) return [];
    const { costMicros: usedMicros, unpricedTurns } = used ?? { costMicros: 0, unpricedTurns: 0 };
    const { level } = checkCostBudget(limitMicros, usedMicros);
    const resetsAt = period.to.toISOString();
    return [{ ...whose, limitMicros, usedMicros, level, resetsAt, unpricedTurns }];
  };

  const { value: ownLimit } = settings['budget.monthlyCostMicrosPerUser'];
  const own =
    ownLimit === null
      ? []
      : describe(
          { scope: 'user', id: userId, label: null },
          ownLimit,
          (await tokenReport(trx, tenant, 'model', { ...paid, userId }, prices)).total,
        );
  if (!everybody) return own;

  const { total, rows } = await tokenReport(trx, tenant, 'project', paid, prices);
  const key = 'budget.monthlyCostMicrosPerProject';
  const entries = await listProjectEntries(trx, tenant, key);
  const projects = (await listProjects(trx, tenant)).flatMap(({ id, name }) => {
    const said = entries.get(id);
    const { value } = resolveSettings(said ? [...layers, said] : layers)[key];
    return describe(
      { scope: 'project', id, label: name },
      value,
      rows.find((row) => row.key === id),
    );
  });
  const organization = { scope: 'organization', id: organizationId, label: null } as const;
  return [...describe(organization, settings['budget.monthlyCostMicros'].value, total), ...projects, ...own];
}
