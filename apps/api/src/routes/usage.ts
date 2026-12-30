import { type SessionUsage, type UsageReport, UsageQuery, type UsageRow } from '@yoke/contracts';
import { countBusySessions, listUsage, sumRunningSeconds, type UsageLine } from '@yoke/db';
import { allows, checkBudget, monthOf } from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { listCostBudgets } from '../cost-budgets.ts';
import { ApiError } from '../http/errors.ts';
import {
  readableSession,
  requirePermission,
  requireWholeOrganization,
  sessionIdOf,
  type TenantRoutes,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { loadSettings, type SettingsConfig } from '../settings.ts';
import { tokenReport } from '../token-report.ts';

/** Adds up the lines of a group, which has one for each profile it used. */
function toRows(lines: readonly UsageLine[], rates: Record<string, number>): UsageRow[] {
  const rows = new Map<string, UsageRow>();
  for (const line of lines) {
    const row = rows.get(line.key) ?? {
      key: line.key,
      label: line.label,
      runningSeconds: 0,
      pausedSeconds: 0,
      machines: 0,
      turns: 0,
      estimatedCostMicros: 0,
    };
    const rate = rates[line.profileId];
    const cost =
      line.runningSeconds === 0 ? 0 : rate === undefined ? null : (line.runningSeconds / 3_600) * rate;
    rows.set(line.key, {
      ...row,
      runningSeconds: row.runningSeconds + line.runningSeconds,
      pausedSeconds: row.pausedSeconds + line.pausedSeconds,
      machines: row.machines + line.machines,
      turns: row.turns + line.turns,
      estimatedCostMicros:
        cost === null || row.estimatedCostMicros === null ? null : row.estimatedCostMicros + Math.round(cost),
    });
  }
  return [...rows.values()];
}

/** What machines and models were used for. Everybody can see their own, `usage.read` shows everybody's. */
export function registerUsageRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  config: SettingsConfig,
): void {
  app.get(
    '/usage',
    tenant(async (call): Promise<UsageReport> => {
      const { trx, ctx, now } = call;
      const { owner, groupBy, accountMode, ...query } = parse(UsageQuery, call.request.query);
      requirePermission(call, owner === 'all' ? 'usage.read' : 'session.read_own');
      requireWholeOrganization(call);
      const month = monthOf(now);
      const from = query.from === undefined ? month.from : new Date(query.from);
      const to = query.to === undefined ? now : new Date(query.to);
      if (from > to) throw new ApiError('validation_failed', '`from` must be before `to`');
      const settings = await loadSettings(trx, ctx, config);
      const userId = owner === 'me' ? ctx.userId : undefined;
      // A machine belongs to neither.
      const lines =
        groupBy === 'model' || groupBy === 'account'
          ? []
          : await listUsage(trx, ctx, { from, to, now, groupBy, userId });
      const filter = { period: { from, to }, userId, accountMode };
      const prices = settings['usage.modelPrices'].value;
      const { value: monthlyMachineHours } = settings['budget.monthlyMachineHours'];
      const used = await sumRunningSeconds(trx, ctx, { ...month, now });
      const busy = await countBusySessions(trx, ctx, { userId: ctx.userId });
      return {
        from: from.toISOString(),
        to: to.toISOString(),
        groupBy,
        owner,
        rows: toRows(lines, settings['usage.hourlyRateMicros'].value),
        tokens: await tokenReport(trx, ctx, groupBy, filter, prices),
        budget: { monthlyMachineHours, ...checkBudget(monthlyMachineHours, used) },
        costBudgets: await listCostBudgets(trx, ctx, { everybody: allows(ctx, 'usage.read'), now }),
        busySessions: { organization: busy.organization, caller: busy.user },
      };
    }),
  );

  app.get(
    '/sessions/:sessionId/usage',
    tenant(async (call): Promise<SessionUsage> => {
      const { trx, ctx } = call;
      const session = await readableSession(call, sessionIdOf(call.request));
      const prices = (await loadSettings(trx, ctx, config))['usage.modelPrices'].value;
      const { total, rows } = await tokenReport(trx, ctx, 'model', { sessionId: session.id }, prices);
      return { total, models: rows };
    }),
  );
}
