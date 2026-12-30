import type { BudgetLevel, BudgetScope, SettingKey } from '@yoke/contracts';

/** The calendar month that `at` is in, in UTC. Budgets count by it. */
export function monthOf(at: Date): { from: Date; to: Date } {
  const [year, month] = [at.getUTCFullYear(), at.getUTCMonth()];
  return { from: new Date(Date.UTC(year, month)), to: new Date(Date.UTC(year, month + 1)) };
}

export interface BudgetState {
  usedMachineHours: number;
  exceeded: boolean;
}

/** A budget is used up when the hours reach it, so a budget of zero stops everything. */
export function checkBudget(budgetHours: number | null, usedSeconds: number): BudgetState {
  const usedMachineHours = usedSeconds / 3_600;
  return { usedMachineHours, exceeded: budgetHours !== null && usedMachineHours >= budgetHours };
}

/** The setting of each limit on money, the widest first. */
export const COST_BUDGETS = [
  ['organization', 'budget.monthlyCostMicros'],
  ['project', 'budget.monthlyCostMicrosPerProject'],
  ['user', 'budget.monthlyCostMicrosPerUser'],
] as const satisfies readonly (readonly [BudgetScope, SettingKey])[];

/** From this share on people are told, while there is still something left. */
const WARNING_PERCENT = 80;

/** Like the machine hours: used up when the cost reaches it, so a budget of zero stops everything. */
export function checkCostBudget(
  limitMicros: number,
  usedMicros: number,
): { level: BudgetLevel; percent: number } {
  // Rounded down, so that 100 is never said while something is left.
  const percent = limitMicros === 0 ? 100 : Math.floor((usedMicros / limitMicros) * 100);
  const level = usedMicros >= limitMicros ? 'exceeded' : percent >= WARNING_PERCENT ? 'warning' : 'ok';
  return { level, percent };
}

const WHOSE_BUDGET: Record<BudgetScope, string> = {
  organization: 'the cost budget of the organization',
  project: 'the cost budget of this project',
  user: 'your cost budget',
};
const day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' });

/** Why a turn cannot start, for everybody who does not get the parts of it. */
export const describeCostRefusal = (scope: BudgetScope, resetsAt: Date): string =>
  `${WHOSE_BUDGET[scope]} is used up for this month; it resets on ${day.format(resetsAt)} (UTC)`;
