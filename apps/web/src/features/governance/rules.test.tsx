import { screen, waitFor, within } from '@testing-library/react';
import type { SettingsPreview } from '@yoke/contracts';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { ME, PROJECT_ID } from '../../demo/demo-data.ts';
import { createDemoGovernance } from '../../demo/demo-governance.ts';
import { PROFILE_IDS } from '../../demo/demo-settings.ts';
import { apiError } from '../../testing/fake-server.ts';
import { openGovernance } from '../../testing/governance-answers.ts';

const API = '/api/v1/orgs/acme';
const setting = (name: string) => screen.findByRole('listitem', { name });
const dialog = () => screen.findByRole('dialog');

describe('the settings of a scope', () => {
  it('say what applies, where it comes from, and why a control is missing', async () => {
    const { container } = openGovernance('/rules');
    expect(await setting('Idle timeout')).toHaveTextContent('15 minutesFrom the platform');
    expect(await setting('Maximum lifetime')).toHaveTextContent(
      /7 daysSet here.*Limited by the platform: at most 30 days/,
    );
    const locked = await setting('Longest life of an API token');
    expect(locked).toHaveTextContent('Locked by the platform. It can only be changed there.');
    expect(within(locked).queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: 'Rules and limits' })).toHaveAttribute('aria-current', 'page');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('are changed after a preview, and appear in the history', async () => {
    const { server, user } = openGovernance('/rules');
    await user.click(
      within(await setting('Idle timeout')).getByRole('button', { name: 'Change Idle timeout' }),
    );
    const form = within(await dialog());
    await user.click(form.getByRole('button', { name: 'Preview' }));
    expect(await form.findByText('Nothing is different yet.')).toBeInTheDocument();

    await user.click(form.getByRole('radio', { name: 'Set it here' }));
    await user.clear(form.getByRole('textbox', { name: 'Value' }));
    await user.click(form.getByRole('button', { name: 'Preview' }));
    expect(await form.findByText(/^Enter a number from/)).toBeInTheDocument();
    await user.type(form.getByRole('textbox', { name: 'Value' }), '10');
    await user.click(form.getByRole('switch', { name: 'Lock it for projects, users, and sessions' }));
    expect(await axeViolations(await dialog())).toEqual([]);
    await user.click(form.getByRole('button', { name: 'Preview' }));

    expect(await form.findByText('15 minutes → 10 minutes')).toBeInTheDocument();
    expect(form.getByText('Locked by the organization')).toBeInTheDocument();
    expect(form.getByRole('alert')).toHaveTextContent('1 project has a value of its own that is overruled');
    expect(form.getByRole('alert')).toHaveTextContent(
      '7 open sessions were created with another value and keep it.',
    );
    expect(server.callsTo(`PUT ${API}/settings`)).toEqual([]);
    await user.click(form.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(server.callsTo(`PUT ${API}/settings`)[0]?.body).toEqual({
      scope: 'organization',
      changes: [{ key: 'session.idleTimeoutSeconds', value: 600, locked: true }],
    });
    expect(await setting('Idle timeout')).toHaveTextContent(/10 minutesSet hereLocked here for projects/);
    await user.click(screen.getByRole('tab', { name: 'History' }));
    const [latest] = within(await screen.findByRole('list', { name: 'Changes' })).getAllByRole('listitem');
    expect(latest).toHaveTextContent(/You.*Idle timeoutInherited →became 10 minutes, locked/);
  });

  it('let an administrator choose the models, also one that is not listed', async () => {
    const { server, user } = openGovernance('/rules');
    const title = 'Allowed models for Claude Code';
    await user.click(await screen.findByRole('button', { name: `Change ${title}` }));
    const form = within(await dialog());
    await user.click(form.getByRole('radio', { name: 'Set it here' }));
    await user.click(form.getByRole('checkbox', { name: 'Sonnet' }));
    await user.type(form.getByRole('textbox', { name: 'Another model' }), '--help{Enter}');
    expect(form.getByText(/^Enter the name of a model/)).toBeInTheDocument();
    await user.clear(form.getByRole('textbox', { name: 'Another model' }));
    await user.type(form.getByRole('textbox', { name: 'Another model' }), 'claude-next{Enter}');
    expect(form.getByRole('checkbox', { name: 'claude-next' })).toBeChecked();
    expect(await axeViolations(await dialog())).toEqual([]);
    await user.click(form.getByRole('button', { name: 'Preview' }));
    expect(await form.findByText('All of them → Sonnet, claude-next')).toBeInTheDocument();
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(await setting(title)).toHaveTextContent('Sonnet, claude-next');
    expect(server.callsTo(`PUT ${API}/settings`)[0]?.body).toMatchObject({
      changes: [{ key: 'model.claude-code.allowed', value: ['sonnet', 'claude-next'] }],
    });
  });

  it('name the provider profile that sessions start on', async () => {
    const { server, user } = openGovernance('/rules');
    await user.click(await screen.findByRole('button', { name: 'Change Default provider profile' }));
    const form = within(await dialog());
    await user.click(form.getByRole('radio', { name: 'Set it here' }));
    expect(form.getByRole('radio', { name: 'Nothing chosen' })).toBeChecked();
    await user.click(form.getByRole('radio', { name: 'team-eu' }));
    await user.click(form.getByRole('button', { name: 'Preview' }));
    expect(await form.findByText('Nothing chosen → team-eu')).toBeInTheDocument();
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(await setting('Default provider profile')).toHaveTextContent('team-eu');
    expect(server.callsTo(`PUT ${API}/settings`)[0]?.body).toMatchObject({
      changes: [{ key: 'provider.defaultProfileId', value: PROFILE_IDS.team }],
    });
  });

  it('let an administrator change the price of a model, and say what that changes', async () => {
    const { server, user } = openGovernance('/rules');
    await user.click(await screen.findByRole('button', { name: 'Change Model prices' }));
    const form = within(await dialog());
    await user.click(form.getByRole('radio', { name: 'Set it here' }));
    await user.click(form.getByRole('button', { name: 'Remove gpt-6-sol' }));
    const sonnet = within(form.getByRole('group', { name: 'claude-sonnet-5-6' }));
    await user.clear(sonnet.getByRole('textbox', { name: 'Output' }));
    await user.type(sonnet.getByRole('textbox', { name: 'Output' }), '12.5');
    await user.click(form.getByRole('button', { name: 'Add a model' }));
    const added = form.getByRole('group', { name: 'the new model' });
    await user.type(within(added).getByRole('textbox', { name: 'Model' }), 'gpt-7*');
    await user.click(form.getByRole('button', { name: 'Preview' }));
    expect(await form.findByText(/^Each model needs a name/)).toBeInTheDocument();
    await user.type(within(added).getByRole('textbox', { name: 'Input' }), '3');
    await user.type(within(added).getByRole('textbox', { name: 'Output' }), '9');
    expect(await axeViolations(await dialog())).toEqual([]);
    await user.click(form.getByRole('button', { name: 'Preview' }));
    expect(await form.findByText('gpt-6-sol: no price any more')).toBeInTheDocument();
    expect(form.getByText('gpt-7*: $3 in, $9 out (new)')).toBeInTheDocument();
    expect(form.getByText(/^claude-sonnet-5-6: \$2 in.*\$10 out → \$2 in.*\$12.5 out$/)).toBeInTheDocument();
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(await setting('Model prices')).toHaveTextContent('3 models');
    expect(server.callsTo(`PUT ${API}/settings`)[0]?.body).toMatchObject({
      changes: [
        {
          key: 'usage.modelPrices',
          value: { 'gpt-7*': { input: 3_000_000, cacheRead: null, cacheWrite: null, output: 9_000_000 } },
        },
      ],
    });
  });

  it('show a refusal next to the field, in words', async () => {
    const { user } = openGovernance(`/rules?scope=project&project=${PROJECT_ID}`);
    const row = await setting('Maximum lifetime');
    await user.click(within(row).getByRole('button'));
    const form = within(await dialog());
    await user.click(form.getByRole('radio', { name: 'Set it here' }));
    const value = form.getByRole('textbox', { name: 'Value' });
    await user.clear(value);
    await user.type(value, '9');
    await user.click(form.getByRole('button', { name: 'Preview' }));
    expect(await form.findByText('The organization allows at most 7 days.')).toBeInTheDocument();
    expect(value).toBeInvalid();
    // What only the organization decides is listed, without a control.
    expect(screen.getByText('Decided elsewhere')).toBeInTheDocument();
  });

  it('keep the change when saving fails, and say why', async () => {
    const { server, user } = openGovernance('/rules');
    server.on(`PUT ${API}/settings`, () =>
      apiError(403, 'forbidden', 'your role does not allow settings.manage'),
    );
    await user.click(await screen.findByRole('button', { name: 'Change Personal connectors' }));
    const form = within(await dialog());
    await user.click(form.getByRole('radio', { name: 'On' }));
    await user.click(form.getByRole('button', { name: 'Preview' }));
    await user.click(await form.findByRole('button', { name: 'Save' }));
    expect(await form.findByText('your role does not allow settings.manage')).toBeInTheDocument();
    await user.click(form.getByRole('button', { name: 'Back' }));
    expect(form.getByRole('radio', { name: 'On' })).toBeChecked();
  });

  it('are only read by a member, who may change their own', async () => {
    const { user } = openGovernance('/rules', { role: 'member' });
    expect(await screen.findByText('You can read these settings, not change them')).toBeInTheDocument();
    await setting('Idle timeout');
    expect(screen.queryByRole('button', { name: /^Change (?!theme)/ })).toBeNull();
    await user.click(screen.getByRole('combobox', { name: 'Settings of' }));
    expect(screen.queryByRole('option', { name: 'Platform' })).toBeNull();
    await user.click(screen.getByRole('option', { name: 'You' }));
    expect(await screen.findByRole('button', { name: 'Change Idle timeout' })).toBeInTheDocument();
    expect(screen.queryByText('You can read these settings, not change them')).toBeNull();
  });

  it('of the platform are for its administrators', async () => {
    const { server, user } = openGovernance('/rules', { platformAdmin: true });
    await user.click(await screen.findByRole('combobox', { name: 'Settings of' }));
    await user.click(screen.getByRole('option', { name: 'Platform' }));
    await user.click(await screen.findByRole('button', { name: 'Change Harnesses' }));
    const form = within(await dialog());
    // The default of the platform, which allows none, is no bound for the platform.
    await user.click(form.getByRole('checkbox', { name: 'Antigravity' }));
    await user.click(form.getByRole('button', { name: 'Preview' }));
    await form.findByRole('button', { name: 'Save' });
    expect(server.callsTo('POST /api/v1/platform/settings/preview')[0]?.body).toEqual({
      changes: [{ key: 'harness.enabled', value: ['claude-code', 'codex', 'antigravity', 'fake'] }],
    });
  });

  it('can be asked for again when they did not load', async () => {
    const { server, user } = openGovernance('/rules');
    const works = createDemoGovernance(Date.now(), ME);
    server.on(`GET ${API}/settings`, () => apiError(500, 'internal', 'the database is away'));
    expect(await screen.findByText('the database is away')).toBeInTheDocument();
    server.on(
      `GET ${API}/settings`,
      () =>
        works.route('GET', new URL(`http://test.invalid${API}/settings`), undefined) ??
        apiError(500, 'internal'),
    );
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await setting('Idle timeout')).toBeInTheDocument();
  });
});

describe('the history', () => {
  it('rolls back after showing what that changes', async () => {
    const { server, user, container } = openGovernance('/rules?view=history');
    const entries = within(await screen.findByRole('list', { name: 'Changes' })).getAllByRole('listitem');
    const [newest, second, third] = entries;
    if (!newest || !third) throw new Error('too few entries');
    expect(second).toHaveTextContent('Rollback');
    expect(third).toHaveTextContent('Grace Hopper');
    expect(entries[3]).toHaveTextContent('Somebody who is not a member');
    expect(await axeViolations(container)).toEqual([]);

    await user.click(within(third).getByRole('button'));
    const older = within(await dialog());
    expect(older.getByText(/2 newer changes are undone too/)).toBeInTheDocument();
    await user.click(older.getByRole('radio', { name: /^How it was after/ }));
    expect(await older.findByText('Locked by the organization')).toBeInTheDocument();
    const previews = server.callsTo(`POST ${API}/settings/rollback/preview`);
    expect(previews.map(({ body }) => (body as { to: string }).to)).toEqual(['before', 'after']);
    expect(server.callsTo(`POST ${API}/settings/preview`)).toEqual([]);
    expect(await axeViolations(await dialog())).toEqual([]);
    await user.click(older.getByRole('button', { name: 'Cancel' }));

    await user.click(within(newest).getByRole('button'));
    const latest = within(await dialog());
    expect(await latest.findByText('400 hours → 300 hours')).toBeInTheDocument();
    expect(latest.queryByRole('radio')).toBeNull();
    expect(server.callsTo(`POST ${API}/settings/rollback`)).toEqual([]);
    await user.click(latest.getByRole('button', { name: 'Roll back' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(server.callsTo(`POST ${API}/settings/rollback`)[0]?.body).toMatchObject({ to: 'before' });
    await waitFor(() => {
      const list = screen.getByRole('list', { name: 'Changes' });
      expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    });
  });

  it('says when a rollback is refused, or would change nothing', async () => {
    const { server, user } = openGovernance('/rules?view=history');
    const answers: SettingsPreview[] = [
      {
        valid: false,
        rejections: [
          {
            key: 'budget.monthlyMachineHours',
            reason: 'over_cap',
            message: 'too much',
            causedBy: 'platform',
            cap: 200,
          },
        ],
        changes: [],
        affected: [],
      },
      { valid: true, rejections: [], changes: [], affected: [] },
    ];
    server.on(`POST ${API}/settings/rollback/preview`, () => {
      const answer = answers.shift();
      return answer ? Response.json(answer) : apiError(404, 'not_found', 'There is no such change.');
    });
    const reopen = async () => {
      const list = await screen.findByRole('list', { name: 'Changes' });
      const [newest] = within(list).getAllByRole('button');
      if (!newest) throw new Error('no entry');
      await user.click(newest);
      return within(await dialog());
    };
    for (const text of [
      'The platform allows at most 200 hours.',
      /^The settings already are as they were then/,
      'There is no such change.',
    ]) {
      const shown = await reopen();
      expect(await shown.findByText(text)).toBeInTheDocument();
      expect(shown.getByRole('button', { name: 'Roll back' })).toBeDisabled();
      await user.click(shown.getByRole('button', { name: 'Cancel' }));
    }
  });

  it('of the platform is previewed there', async () => {
    const { server, user } = openGovernance('/rules', { platformAdmin: true });
    await user.click(await screen.findByRole('combobox', { name: 'Settings of' }));
    await user.click(screen.getByRole('option', { name: 'Platform' }));
    await user.click(await screen.findByRole('button', { name: 'Change Personal connectors' }));
    const form = within(await dialog());
    await user.click(form.getByRole('radio', { name: 'Set it here' }));
    await user.click(form.getByRole('radio', { name: 'Off' }));
    await user.click(form.getByRole('button', { name: 'Preview' }));
    await user.click(await form.findByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await user.click(screen.getByRole('tab', { name: 'History' }));
    await user.click(await screen.findByRole('button', { name: /^Roll back/ }));
    expect(await within(await dialog()).findByText('Off → On')).toBeInTheDocument();
    expect(server.callsTo('POST /api/v1/platform/settings/rollback/preview')[0]?.body).toMatchObject({
      to: 'before',
    });
  });

  it('offers no rollback to those who may not change the settings', async () => {
    openGovernance('/rules?view=history', { role: 'viewer' });
    await screen.findByRole('list', { name: 'Changes' });
    expect(screen.queryByRole('button', { name: /^Roll back/ })).toBeNull();
  });
});
