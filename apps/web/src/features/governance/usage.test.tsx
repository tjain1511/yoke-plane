import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { ME } from '../../demo/demo-data.ts';
import { createDemoGovernance, demoUsage } from '../../demo/demo-governance.ts';
import { apiError } from '../../testing/fake-server.ts';
import { openGovernance } from '../../testing/governance-answers.ts';

const API = '/api/v1/orgs/acme';

describe('usage', () => {
  it('compares hours and sessions with their limits, for administrators of everybody', async () => {
    const { server, user, container } = openGovernance('/usage');
    const hours = await screen.findByRole('meter', { name: 'Machine hours this month' });
    expect(hours).toHaveAttribute('aria-valuetext', '330.8 h of 400 h');
    await waitFor(() => {
      expect(screen.getByRole('meter', { name: 'All sessions at once' })).toHaveAttribute(
        'aria-valuetext',
        '9 of 20',
      );
    });
    expect(screen.getByRole('meter', { name: 'Your sessions at once' })).toHaveAttribute(
      'aria-valuetext',
      '9 of 10',
    );
    const table = await screen.findByRole('table', { name: 'Usage this month' });
    expect(within(table).getByRole('row', { name: /Grace Hopper/ })).toHaveTextContent(
      '118.3 h20 h1714114.20',
    );
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('combobox', { name: 'Group by' }));
    await user.click(screen.getByRole('option', { name: 'Harness' }));
    expect(await screen.findByRole('row', { name: /Claude Code/ })).toBeInTheDocument();
    expect(server.callsTo(`GET ${API}/usage`).at(-1)?.query.toString()).toBe('groupBy=harness&owner=all');
  });

  it('says what a used up budget and a full quota stop', async () => {
    const { server } = openGovernance('/usage', { role: 'member' });
    const report = demoUsage(Date.now(), 'project', 'me');
    const budget = { monthlyMachineHours: 300, usedMachineHours: 330.8, exceeded: true };
    const busySessions = { organization: 20, caller: 10 };
    server.on(`GET ${API}/usage`, () => Response.json({ ...report, budget, busySessions }));
    expect(await screen.findByText('The machine hours of this month are used up')).toBeInTheDocument();
    expect(screen.getByText(/No machine starts or wakes up in this organization/)).toBeInTheDocument();
    expect(await screen.findByText('You have as many sessions as you may have at once')).toBeInTheDocument();
    expect(
      screen.getByText('The organization has as many sessions as it may have at once'),
    ).toBeInTheDocument();
    // The numbers of the quotas are for everybody, unlike what the others used.
    expect(screen.getByRole('meter', { name: 'All sessions at once' })).toHaveAttribute(
      'aria-valuetext',
      '20 of 20',
    );
    expect(screen.queryByRole('combobox', { name: 'Whose' })).toBeNull();
    for (const { query } of server.callsTo(`GET ${API}/usage`)) expect(query.get('owner')).toBe('me');
  });

  it('counts without a limit when there is none', async () => {
    const { server } = openGovernance('/usage');
    const report = demoUsage(Date.now(), 'user', 'all');
    // The other organization of the demo limits only what one person may have.
    const withoutTotal = createDemoGovernance(Date.now(), ME).route(
      'GET',
      new URL('http://test.invalid/api/v1/orgs/globex/settings'),
      undefined,
    );
    server
      .on(`GET ${API}/usage`, () =>
        Response.json({ ...report, busySessions: { organization: 130, caller: 0 } }),
      )
      .on(`GET ${API}/settings`, () => withoutTotal?.clone() ?? apiError(500, 'internal'));
    expect(await screen.findByText('130, no limit')).toBeInTheDocument();
    expect(screen.queryByRole('meter', { name: 'All sessions at once' })).toBeNull();
    expect(screen.getByRole('meter', { name: 'Your sessions at once' })).toHaveAttribute(
      'aria-valuetext',
      '0 of 2',
    );
  });

  it('says so when nothing was used', async () => {
    const { server } = openGovernance('/usage');
    server.on(`GET ${API}/usage`, () => Response.json({ ...demoUsage(Date.now(), 'user', 'all'), rows: [] }));
    expect(await screen.findByText('No machine was used this month')).toBeInTheDocument();
  });
});

describe('cost and tokens', () => {
  const COST = '/usage?view=cost';
  const section = async (name: string) => within(await screen.findByRole('region', { name }));

  it('shows money for API keys only, and what a plan would have cost as such', async () => {
    const { server, user, container } = openGovernance(COST);
    const keys = await section('API keys');
    const table = within(await keys.findByRole('table', { name: 'API keys by model' }));
    expect(table.getByRole('row', { name: /claude-opus-5-6/ })).toHaveTextContent('$51.3666.6M61.4M912K148');
    expect(table.getByRole('row', { name: /gpt-7-preview/ })).toHaveTextContent('No price');
    expect(keys.getByText('$73.89')).toBeInTheDocument();
    const plans = await section('Subscriptions');
    expect(await plans.findByRole('columnheader', { name: 'Equivalent at list price' })).toBeInTheDocument();
    expect(plans.queryByRole('columnheader', { name: 'Cost' })).toBeNull();
    expect(plans.getByText(/none of this was spent/)).toBeInTheDocument();
    const modes = server.callsTo(`GET ${API}/usage`).map(({ query }) => query.get('accountMode'));
    expect([...new Set(modes)].sort()).toEqual(['api_key', 'subscription_stored']);
    expect(await axeViolations(container)).toEqual([]);

    await user.click(screen.getByRole('combobox', { name: 'Group by' }));
    await user.click(screen.getByRole('option', { name: 'Person' }));
    const people = within(await keys.findByRole('table', { name: 'API keys by person' }));
    expect(people.getByRole('row', { name: /Grace Hopper/ })).toHaveTextContent('at least $21.25');
  });

  it('shows the budgets of the month, and what is missing in them', async () => {
    const { container } = openGovernance(COST);
    expect(await screen.findByRole('meter', { name: 'The whole organization' })).toHaveAttribute(
      'aria-valuetext',
      '$73.89 of $100.00',
    );
    expect(screen.getByRole('meter', { name: 'Website' })).toHaveAttribute(
      'aria-valuetext',
      '$73.89 of $80.00',
    );
    expect(screen.getByRole('meter', { name: 'You' })).toBeInTheDocument();
    expect(screen.getAllByText(/turns have no price and are not in it, so more was spent/)[0]).toBeVisible();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('shows somebody without the right to all usage only their own budget, and says when it stops them', async () => {
    const { server } = openGovernance(COST, { role: 'member' });
    const report = demoUsage(Date.now(), 'model', 'me', 'api_key');
    const costBudgets = report.costBudgets.map((budget) => ({
      ...budget,
      ...{ usedMicros: 80_000_000, level: 'exceeded' as const },
    }));
    server.on(`GET ${API}/usage`, () => Response.json({ ...report, costBudgets }));
    expect(await screen.findByText(/Used up: no turn with an API key starts/)).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: 'You' })).toBeInTheDocument();
    expect(screen.queryByRole('meter', { name: 'The whole organization' })).toBeNull();
  });

  it('shows no budgets where none is set', async () => {
    const { server } = openGovernance(COST);
    const report = demoUsage(Date.now(), 'model', 'all', 'api_key');
    server.on(`GET ${API}/usage`, () => Response.json({ ...report, costBudgets: [] }));
    await section('API keys');
    expect(screen.queryByRole('heading', { name: 'Budgets' })).toBeNull();
  });

  it('says which model has no price, and leads to the price list', async () => {
    openGovernance(COST);
    const keys = await section('API keys');
    expect(await keys.findByText('6 turns have no price, so the sums are too low')).toBeInTheDocument();
    expect(keys.getByText(/There is no price for gpt-7-preview/)).toBeInTheDocument();
    expect(keys.getByRole('link', { name: 'Rules and limits' })).toHaveAttribute(
      'href',
      '/o/acme/settings/rules',
    );
  });

  it('reads the chart out day by day', async () => {
    const { user } = openGovernance(COST);
    const keys = await section('API keys');
    const chart = await keys.findByRole('group', { name: 'Cost by day, in UTC' });
    expect(chart.querySelectorAll('[data-day]')).toHaveLength(new Date().getUTCDate());
    chart.focus();
    await user.keyboard('{End}');
    const today = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    expect(keys.getByText(new RegExp(`^${today.format(new Date())}: \\$`))).toBeInTheDocument();
  });

  it('is only one’s own for a member', async () => {
    const { server } = openGovernance(COST, { role: 'member' });
    await (await section('API keys')).findByRole('table');
    for (const { query } of server.callsTo(`GET ${API}/usage`)) expect(query.get('owner')).toBe('me');
    expect(screen.queryByRole('combobox', { name: 'Whose' })).toBeNull();
  });

  it('says so when no turn used an account of a kind', async () => {
    const { server } = openGovernance(COST);
    const none = createDemoGovernance(Date.now(), ME).route(
      'GET',
      new URL('http://test.invalid/api/v1/orgs/initech/usage?groupBy=model'),
      undefined,
    );
    server.on(`GET ${API}/usage`, () => none?.clone() ?? apiError(500, 'internal'));
    expect(await screen.findByText('No turn used an API key')).toBeInTheDocument();
    expect(await screen.findByText('No turn used a subscription')).toBeInTheDocument();
  });
});
