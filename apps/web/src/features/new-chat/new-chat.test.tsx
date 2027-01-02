import type { HarnessView, Me, Role } from '@yoke/contracts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { accountPools, createDemoAutomation } from '../../demo/demo-automation.ts';
import { pluginViews } from '../../demo/demo-plugins.ts';
import { CONNECTOR_IDS } from '../../demo/demo-connectors.ts';
import { COLLEAGUE_ID, listed, ME, PROJECT_ID, projects, sessions } from '../../demo/demo-data.ts';
import { BINDING_IDS, secretBindings } from '../../demo/demo-secrets.ts';
import {
  ACCOUNT_IDS,
  demoAccountLimits,
  harnessAccounts,
  harnesses,
  PROFILE_IDS,
  providerDetails,
  TEAM_NOTE,
  SESSION_DEFAULTS,
} from '../../demo/demo-settings.ts';
import { gitHost } from '../../demo/demo-git.ts';
import { apiError, deferred, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import {
  answerSettings,
  CONNECTORS,
  HARNESSES,
  LIMITS,
  PROFILES,
  refreshOf,
} from '../../testing/settings-answers.ts';
import { snapshotOf } from '../../testing/snapshot.ts';
// Loaded before the first test, see `renderApp`.
import './new-chat-page.tsx';

const ORG = '/api/v1/orgs/acme';
const CREATE = `POST ${ORG}/sessions`;
const PROJECTS = `GET ${ORG}/projects`;
const DEFAULTS = `GET ${ORG}/session-defaults`;
const POOLS = `GET ${ORG}/harness-account-pools`;
const [example] = sessions(Date.now());
if (!example) throw new Error('no example session');
const first = example;
const SESSION = `GET ${ORG}/sessions/${first.id}`;

const signedInAs = (role: Role): Me => ({
  ...ME,
  activeOrganizationSlug: 'acme',
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});

function serverFor(role: Role = 'admin', answers: Parameters<typeof answerSettings>[1] = {}) {
  return answerSettings(new FakeServer(signedInAs(role)), answers)
    .on(`GET ${ORG}/sessions`, () => page([listed(first)]))
    .on(PROJECTS, () => page(projects(0)))
    .on(DEFAULTS, () => Response.json(SESSION_DEFAULTS))
    .on(SESSION, () => Response.json(first))
    .on(`${SESSION}/connectors`, () => page([]))
    .on(`${SESSION}/secret-bindings`, () => page([]))
    .on(`${SESSION}/access`, () => apiError(403, 'forbidden'));
}
const open = (server: FakeServer) => ({ server, ...renderApp('/o/acme/new', server) });
type User = ReturnType<typeof renderApp>['user'];

const composer = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
/** Of the form "Name: what is chosen". */
const chip = (name: string) => screen.findByRole('button', { name: new RegExp(`^${name}(:|$)`) });
const pick = async (user: User, name: string, option: string | RegExp) => {
  await user.click(await chip(name));
  await user.click(await screen.findByRole('option', { name: option }));
};
/** In the menu of the agent, or behind one of the rows below the models. */
const pickAgent = async (user: User, option: string | RegExp, behind?: string) => {
  await user.click(await chip('Agent'));
  if (behind) await user.click(await screen.findByRole('menuitem', { name: new RegExp(`^${behind}`) }));
  // By touch: without a layout, a mouse on its way to the second menu closes it.
  const target = await screen.findByRole('menuitemradio', { name: option });
  await user.pointer([{ keys: '[TouchA]', target }]);
};
/** In the navigation; the page of the sessions has another. */
const newSession = () =>
  within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'New chat' });
const bodies = (server: FakeServer) => server.callsTo(CREATE).map(({ body }) => body);

describe('the common case', () => {
  it('is: type and press Enter', async () => {
    const answer = deferred<Response>();
    const { server, user, router, streams, container } = open(serverFor().on(CREATE, () => answer.promise));
    const input = await composer();
    await waitFor(() => {
      expect(input).toHaveFocus();
    });
    expect(await chip('Project')).toHaveTextContent('Website');
    expect(await chip('Agent')).toHaveTextContent(/Claude Code · Default$/);
    expect(await chip('Compute provider')).toHaveTextContent('Local');
    expect(input).toHaveAccessibleDescription('Enter to send, Shift+Enter for a new line');
    expect(document.title).toBe('New chat · Yoke Plane');
    expect(await axeViolations(container)).toEqual([]);

    await user.keyboard('Fix the{Shift>}{Enter}{/Shift}login{Enter}');
    // On screen before the server has answered.
    expect(await screen.findByRole('heading', { level: 1, name: 'Fix the' })).toBeInTheDocument();
    expect(screen.getByText(/You said:/).parentElement).toHaveTextContent('Fix the login');
    expect(screen.getByText('Waiting for the machine').closest('[role=status]')).not.toBeNull();
    expect(input).toHaveValue('');
    expect(await axeViolations(container)).toEqual([]);
    // What is typed meanwhile belongs to the session.
    await user.keyboard('And then');
    await waitFor(() => {
      expect(server.callsTo(CREATE)).toHaveLength(1);
    });
    answer.resolve(Response.json(first, { status: 201 }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/o/acme/sessions/${first.id}`);
    });
    const [call] = server.callsTo(CREATE);
    expect(call?.body).toEqual({
      projectId: PROJECT_ID,
      harness: 'claude-code',
      harnessAccountId: ACCOUNT_IDS.own,
      providerProfileId: PROFILE_IDS.local,
      firstMessage: 'Fix the\nlogin',
    });
    expect(call?.headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(call?.headers.get('x-csrf-token')).toBe(ME.csrfToken);

    // The conversation is there before its first event, and the person can go on writing.
    const log = await screen.findByRole('log', { name: 'Conversation' });
    expect(within(log).getByText(/Fix the/)).toBeInTheDocument();
    expect(await composer()).toHaveValue('And then');
    expect(await composer()).toHaveFocus();
    act(() => {
      streams.at(-1)?.open();
      streams.at(-1)?.send(snapshotOf([], { session: first }));
    });
    await waitFor(() => {
      expect(within(log).queryByText(/Fix the/)).toBeNull();
    });
    expect(await composer()).toHaveFocus();
  });

  it('does not make a fast person wait for the choices', async () => {
    const answer = deferred<Response>();
    const { server, user } = open(
      serverFor()
        .on(HARNESSES, () => answer.promise)
        .on(CREATE, () => apiError(409, 'quota_exceeded')),
    );
    await user.type(await composer(), 'Quick{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Quick' })).toBeInTheDocument();
    expect(server.callsTo(CREATE)).toEqual([]);
    answer.resolve(page(harnesses(harnessAccounts(0))));
    await waitFor(() => {
      expect(bodies(server)).toMatchObject([{ harness: 'claude-code', firstMessage: 'Quick' }]);
    });
  });

  it('keeps an unfinished text, also while other pages are open', async () => {
    const { user } = open(serverFor());
    await user.type(await composer(), 'Not finished');
    await user.click(screen.getByRole('link', { name: 'All sessions' }));
    await screen.findByRole('heading', { level: 1, name: 'All sessions' });
    await user.click(newSession());
    expect(await composer()).toHaveValue('Not finished');
  });
});

describe('a refusal', () => {
  it('gives the text back, and repeats the request with the same key until something changes', async () => {
    const { server, user, container } = open(
      serverFor().on(CREATE, () => apiError(409, 'quota_exceeded', 'you have too many sessions')),
    );
    await user.type(await composer(), 'Hello{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('You have too many sessions.');
    expect(await composer()).toHaveValue('Hello');
    expect(await composer()).toHaveFocus();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(server.callsTo(CREATE)).toHaveLength(2);
    });
    await waitFor(async () => {
      expect(await composer()).toHaveValue('Hello');
    });
    await pickAgent(user, 'Scripted (development)');
    // It was about the choices as they were.
    expect(screen.queryByRole('alert')).toBeNull();
    // The models of the harness are still offered. Whoever wants none of them goes on writing.
    await user.keyboard('{Escape}');
    await waitFor(async () => {
      expect(await composer()).toHaveFocus();
    });
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(server.callsTo(CREATE)).toHaveLength(3);
    });
    const [one, two, three] = server.callsTo(CREATE).map(({ headers }) => headers.get('idempotency-key'));
    expect(two).toBe(one);
    expect(three).not.toBe(one);
  });

  it.each([
    ['harness_not_enabled', {}, 'Agent'],
    ['auth_mode_not_allowed', {}, 'Agent'],
    ['provider_incompatible', {}, 'Compute provider'],
    ['connector_not_allowed', {}, 'Connectors'],
    ['model_not_available', {}, 'Agent'],
    ['setting_locked', { setting: 'session.permissionMode' }, 'Permission mode'],
    ['setting_locked', { setting: 'model.allowed' }, 'Agent'],
    ['git_account_required', {}, 'Repository'],
    ['git_host_failed', {}, 'Repository'],
    ['not_allowed_by_policy', { setting: 'git.allowedOwners' }, 'Repository'],
    ['validation_failed', { fields: [{ path: 'repository.url', message: 'not allowed' }] }, 'Repository'],
    ['validation_failed', { fields: [{ path: 'connectorIds.0', message: 'not allowed' }] }, 'Connectors'],
  ] as const)('%s %o marks the choice it is about: %s', async (code, details, name) => {
    const { user } = open(
      serverFor().on(CREATE, () =>
        Response.json({ error: { code, message: 'not allowed', details } }, { status: 422 }),
      ),
    );
    await user.type(await composer(), 'Hello{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Not allowed.');
    expect(await chip(name)).toHaveAttribute('data-invalid');
  });

  it('of a missing account can be answered in place', async () => {
    const { user } = open(serverFor().on(CREATE, () => apiError(422, 'harness_account_required')));
    await user.type(await composer(), 'Hello{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Connect Claude Code' }));
    expect(await screen.findByRole('dialog', { name: 'Add a harness account' })).toBeInTheDocument();
  });

  it('that arrives after the person has left keeps the text for later', async () => {
    const answer = deferred<Response>();
    const { server, user, router } = open(serverFor().on(CREATE, () => answer.promise));
    await user.type(await composer(), 'Hello{Enter}');
    await waitFor(() => {
      expect(server.callsTo(CREATE)).toHaveLength(1);
    });
    await user.click(screen.getByRole('link', { name: 'All sessions' }));
    await screen.findByRole('heading', { level: 1, name: 'All sessions' });
    await act(async () => {
      answer.resolve(apiError(409, 'quota_exceeded'));
      await answer.promise;
    });
    expect(router.state.location.pathname).toBe('/o/acme/sessions');
    await user.click(newSession());
    expect(await composer()).toHaveValue('Hello');
  });
});

describe('the choices', () => {
  it('are remembered for the next session, and go back to the text', async () => {
    const server = serverFor().on(CREATE, () => apiError(409, 'quota_exceeded'));
    const { user, unmount } = open(server);
    await user.type(await composer(), 'Hello');
    await pick(user, 'Project', 'Platform');
    expect(await composer()).toHaveFocus();
    await pickAgent(user, /^Acme shared key/, 'Account');
    await pick(user, 'Compute provider', /^Daytona: team-eu/);
    await pickAgent(user, /^Sonnet/);
    await user.click(await chip('Permission mode'));
    await user.click(await screen.findByRole('menuitemradio', { name: /^Ask/ }));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    const expected = {
      projectId: projects(0)[1]?.id,
      harness: 'claude-code',
      harnessAccountId: ACCOUNT_IDS.shared,
      providerProfileId: PROFILE_IDS.team,
      model: 'sonnet',
      permissionMode: 'ask',
      firstMessage: 'Hello',
    };
    await waitFor(() => {
      expect(bodies(server)).toEqual([expected]);
    });
    unmount();

    const again = open(server);
    expect(await chip('Agent')).toHaveTextContent('Claude Code · Sonnet');
    await again.user.type(await composer(), 'Hello{Enter}');
    await waitFor(() => {
      expect(bodies(server)).toEqual([expected, expected]);
    });
  });

  it('survive storage that holds something else', async () => {
    localStorage.setItem(
      `yoke.new-chat.v1:${ME.user.id}:${ME.organizations[0]?.id ?? ''}`,
      '{"harness":"vim","projectId":7}',
    );
    open(serverFor());
    expect(await chip('Project')).toHaveTextContent('Website');
  });

  it('say why something cannot be chosen', async () => {
    const { user } = open(serverFor());
    await user.click(await chip('Agent'));
    const list = await screen.findByRole('group', { name: 'Harness' });
    const antigravity = within(list).getByRole('menuitemradio', { name: /^Antigravity/ });
    expect(antigravity).toHaveAttribute('aria-disabled', 'true');
    expect(antigravity).toHaveTextContent('not enabled on this installation');
    expect(await axeViolations(screen.getByRole('menu'))).toEqual([]);
    await user.keyboard('{Escape}');
    expect(await chip('Agent')).toHaveFocus();
    await user.click(await chip('Compute provider'));
    const railway = await screen.findByRole('option', { name: /^Railway/ });
    expect(railway).toHaveAttribute('aria-disabled', 'true');
    expect(railway).toHaveTextContent('does not have Claude Code');
    // The largest machine of the account is left out where the size is known.
    expect(screen.getByRole('option', { name: 'Daytona: team-eu' })).toHaveAccessibleDescription(
      `${TEAM_NOTE} 4 to 16 vCPU · 4 to 32 GiB · from 10 GiB disk · eu ` +
        'Isolation: MicroVM. Pause: Keeps the disk',
    );
    expect(await axeViolations(screen.getByRole('listbox'))).toEqual([]);
  });

  it('show the whole note of a provider, as text', async () => {
    const note = `<b>Ask first</b> ${'x'.repeat(180)}`;
    const noted = providerDetails(0).map((profile) =>
      profile.id === PROFILE_IDS.local ? { ...profile, note } : profile,
    );
    const { user } = open(serverFor('admin', { profiles: noted }));
    await user.click(await chip('Compute provider'));
    const option = await screen.findByRole('option', { name: 'Local' });
    const text = within(option).getByText(note);
    expect(text.closest('.truncate')).toBeNull();
    expect(text.parentElement).toHaveClass('wrap-anywhere');
  });

  it('offer the pools of a harness, and explain one that has no account to give', async () => {
    const demo = createDemoAutomation(Date.now());
    const pools = accountPools(Date.now());
    const { server, user } = open(
      serverFor()
        .on(POOLS, () => page(pools))
        .on(CREATE, ({ body }) => demo.poolRefusal(body as never) ?? apiError(500, 'internal')),
    );
    await user.type(await composer(), 'Hello');
    await pickAgent(user, /^Trial keys.*Pool of 2 accounts/, 'Account');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /No account of this pool.*back in about 18 minutes/,
    );
    expect(bodies(server)).toMatchObject([{ harnessAccountPoolId: pools[1]?.id }]);
    expect(bodies(server)[0]).not.toHaveProperty('harnessAccountId');
  });

  it('show how full the plan of the chosen account is, and nothing for one without a plan', async () => {
    const { user } = open(serverFor());
    const indicator = await screen.findByRole('button', { name: 'Usage limits, nearly used up' });
    expect(indicator).toHaveTextContent('');
    await user.click(indicator);
    const limits = await screen.findByRole('dialog', { name: /account$/ });
    expect(within(limits).getByRole('meter', { name: 'Weekly limit' })).toBeInTheDocument();
    expect(limits).toHaveTextContent('My Claude plan');
    expect(await axeViolations(limits)).toEqual([]);
    await user.keyboard('{Escape}');
    await pickAgent(user, /^Acme shared key/, 'Account');
    expect(screen.queryByRole('button', { name: /^Usage limits/ })).toBeNull();
  });

  it('show the plan of the only account, for which there is nothing to choose', async () => {
    const accounts = harnessAccounts(0).filter(({ id }) => id === ACCOUNT_IDS.own);
    open(serverFor('member', { accounts }).on(LIMITS, () => page(demoAccountLimits(Date.now(), 'me'))));
    expect(await chip('Agent')).toHaveTextContent(/Claude Code · Default$/);
    expect(await screen.findByRole('button', { name: /^Usage limits/ })).toBeInTheDocument();
  });

  it('show the plan that is chosen, of several for one harness', async () => {
    const [plan] = demoAccountLimits(Date.now(), 'me');
    const [own] = harnessAccounts(0);
    if (!plan || !own) throw new Error('no example plan');
    const second = { ...plan, account: { ...plan.account, id: PROFILE_IDS.team, label: 'My second plan' } };
    const accounts = [own, { ...own, id: second.account.id, label: second.account.label }];
    const { server, user } = open(
      serverFor('member', { accounts })
        .on(LIMITS, () => page([plan, second]))
        .on(refreshOf(second.account.id), () => Response.json({ outcome: 'live', limits: second })),
    );
    const openLimits = async () => {
      await user.click(await screen.findByRole('button', { name: /^Usage limits/ }));
      return screen.findByRole('dialog', { name: /account$/ });
    };
    expect(await openLimits()).toHaveTextContent(/^My Claude plan/);
    await user.keyboard('{Escape}');
    await pickAgent(user, /^My second plan/, 'Account');
    expect(await openLimits()).toHaveTextContent(/^My second plan/);
    expect(server.callsTo(refreshOf(second.account.id))).toHaveLength(1);
  });

  it('do without a repository where git is turned off', async () => {
    const { user } = open(serverFor().on(`GET ${ORG}/git/hosts`, () => page([gitHost({ enabled: false })])));
    await user.click(await chip('Project'));
    expect(screen.queryByRole('button', { name: /^Repository:/, hidden: true })).toBeNull();
  });

  it('do without what is not essential', async () => {
    const { server, user } = open(
      serverFor()
        .on(POOLS, () => apiError(500, 'internal'))
        .on(LIMITS, () => apiError(500, 'internal'))
        .on(`GET ${ORG}/git/hosts`, () => apiError(500, 'internal'))
        .on(DEFAULTS, () => apiError(500, 'internal'))
        .on(CONNECTORS, () => apiError(500, 'internal'))
        .on(`GET ${ORG}/secret-bindings`, () => apiError(500, 'internal'))
        .on(CREATE, () => apiError(409, 'quota_exceeded')),
    );
    await user.click(await chip('Connectors'));
    expect(await screen.findByText(/connectors could not be loaded/)).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.type(await composer(), 'Hello{Enter}');
    await waitFor(() => {
      expect(bodies(server)).toHaveLength(1);
    });
  });
});

describe('the agent', () => {
  const menu = async (user: User) => {
    await user.click(await chip('Agent'));
    return within(await screen.findByRole('menu'));
  };

  it('is a harness and one of its models, chosen in one place', async () => {
    const { server, user } = open(serverFor().on(CREATE, () => apiError(409, 'quota_exceeded')));
    await user.type(await composer(), 'Hello');
    expect(screen.queryByRole('button', { name: /^(Harness|Model):/ })).toBeNull();
    const agent = await menu(user);
    expect(agent.getByRole('menuitemradio', { name: /^Fable/ })).toHaveAttribute('aria-disabled', 'true');
    expect(agent.getByRole('menuitem', { name: /^Account/ })).toHaveTextContent('My Claude plan');
    await user.click(agent.getByRole('menuitemradio', { name: 'Scripted (development)' }));
    // Its models take the place of the others.
    const models = within(agent.getByRole('group', { name: 'Model' }));
    expect(models.getByRole('menuitemradio', { name: /^Default \(Fake Standard\)/ })).toBeChecked();
    expect(models.queryByRole('menuitemradio', { name: /^Opus/ })).toBeNull();
    expect(agent.queryByRole('menuitem', { name: /^Account/ })).toBeNull();
    await user.click(models.getByRole('menuitemradio', { name: /^Fake Deep/ }));
    expect(await composer()).toHaveFocus();
    await pickAgent(user, /^Max/, 'Effort');
    expect(await composer()).toHaveFocus();
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
    expect(await chip('Agent')).toHaveTextContent(/Scripted \(development\) · Fake Deep Max$/);
    expect(await chip('Agent')).toHaveAccessibleName(
      'Agent: Scripted (development), model Fake Deep, effort max',
    );
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(bodies(server)).toMatchObject([
        { harness: 'fake', model: 'fake-deep', reasoningEffort: 'max', firstMessage: 'Hello' },
      ]);
    });
  });

  it('can be chosen with the keyboard alone', async () => {
    const { user } = open(serverFor());
    (await chip('Agent')).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(screen.getByRole('menuitemradio', { name: 'Scripted (development)' })).toHaveFocus();
    });
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('menuitemradio', { name: 'Claude Code' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemradio', { name: /^Default/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(await chip('Agent')).toHaveTextContent(/Claude Code · Opus$/);
    expect(await composer()).toHaveFocus();
  });

  it('can be a model that is not in the list', async () => {
    const { user } = open(serverFor());
    await user.click((await menu(user)).getByRole('menuitem', { name: 'Another model…' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Another model' }));
    await user.type(dialog.getByRole('textbox', { name: 'Model ID' }), 'my-own-1{Enter}');
    expect(await chip('Agent')).toHaveTextContent('Claude Code · my-own-1');
    await waitFor(async () => {
      expect(await composer()).toHaveFocus();
    });
    expect((await menu(user)).getByRole('menuitemradio', { name: /^my-own-1/ })).toHaveTextContent(
      'Not in the list',
    );
  });

  it('has everything but the models in sight, also with many of them', async () => {
    const own = { ...(harnessAccounts(0)[0] as never as object), harness: 'codex' };
    const accounts = [own, { ...own, id: ACCOUNT_IDS.shared, label: 'Team key', scope: 'organization' }];
    const { user } = open(serverFor('admin', { accounts: accounts as never }));
    const agent = await menu(user);
    expect(await chip('Agent')).toHaveTextContent(/Codex · GPT-6\.3-Astra Medium$/);
    const scrolled = agent.getByRole('group', { name: 'Model' }).closest('[data-scrolls]');
    // The default, and the first four of twelve.
    expect(agent.getAllByRole('menuitemradio', { name: /GPT/ })).toHaveLength(5);
    for (const row of [/^Effort.*Medium/, /^More models/, /^Account.*My Claude plan/]) {
      expect(scrolled).not.toContainElement(agent.getByRole('menuitem', { name: row }));
    }
    expect(scrolled).not.toContainElement(agent.getByRole('group', { name: 'Harness' }));
  });
});

describe('the row below the composer', () => {
  const row = () => screen.findByRole('group', { name: 'Where the session runs and what it can reach' });

  it('has everything in the order of the keyboard, in one line', async () => {
    open(serverFor());
    const buttons = within(await row()).getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Repository: Add repository',
      'Compute provider: Local',
      'Connectors: No connectors',
      'Skills: No skills',
      'Plugins: No plugins',
      'Project: Website',
    ]);
    // Without room for all, the chips scroll, and nothing goes on to a second line.
    const chips = buttons[0]?.parentElement;
    expect(chips).toHaveClass('min-w-0', '@max-lg:overflow-x-auto');
    for (const element of [await row(), chips]) expect(element).not.toHaveClass('flex-wrap');
    // With room, names give way and counts stay whole.
    expect(await chip('Skills')).toHaveClass('shrink-0');
    expect(await chip('Compute provider')).toHaveClass('shrink');
  });

  it('shortens a long name of a provider, and says it in full', async () => {
    const name = 'live daytona claude-code for the whole platform team';
    const long = providerDetails(0).map((profile) =>
      profile.id === PROFILE_IDS.team ? { ...profile, name } : profile,
    );
    const { user } = open(serverFor('admin', { profiles: long }));
    await pick(user, 'Compute provider', new RegExp(`^Daytona: ${name}`));
    const button = await chip('Compute provider');
    expect(button).toHaveAccessibleName(`Compute provider: Daytona: ${name}`);
    expect(button).toHaveClass('max-w-44');
    expect(within(button).getByText(name)).toHaveClass('truncate');
    await user.hover(button);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(`Runs on Daytona: ${name}`);
  });

  it('says where a session runs also when there is nothing to choose', async () => {
    const [only] = providerDetails(0);
    if (!only) throw new Error('no example provider');
    const { user } = open(serverFor('admin', { profiles: [only] }));
    const button = await chip('Compute provider');
    expect(button).toHaveTextContent('Local');
    expect(button.querySelectorAll('svg')).toHaveLength(1);
    await user.click(button);
    expect(await screen.findByRole('option', { name: /^Local/ })).toHaveTextContent(/Isolation/);
  });

  it('has the servers of the chosen plugins locked among the connectors', async () => {
    const { server, user } = open(serverFor('admin', { plugins: pluginViews(0) }));
    await user.click(await chip('Connectors'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Connectors' }));
    const list = within(await dialog.findByRole('list', { name: 'MCP servers of plugins' }));
    expect(list.getByRole('checkbox', { name: 'Delivery board' })).toHaveAttribute('aria-disabled', 'true');
    expect(list.getByRole('checkbox', { name: 'tickets' })).toHaveAccessibleDescription(/TICKETS_TOKEN/);
    expect(await axeViolations(document.body)).toEqual([]);
    const [remove] = list.getAllByRole('button', { name: 'Remove the plugin delivery' });
    if (!remove) throw new Error('no button');
    await user.click(remove);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(dialog.queryByRole('list', { name: 'MCP servers of plugins' })).toBeNull();
    });
    await user.keyboard('{Escape}');
    await user.type(await composer(), 'Hello{Enter}');
    await waitFor(() => {
      expect(bodies(server)).toMatchObject([{ pluginIds: [] }]);
    });
  });

  it('counts the connectors of the session', async () => {
    const { server, user } = open(serverFor().on(CREATE, () => apiError(409, 'quota_exceeded')));
    await user.type(await composer(), 'Hello');
    await user.click(await chip('Connectors'));
    const dialog = await screen.findByRole('dialog', { name: 'Connectors' });
    await user.click(await within(dialog).findByRole('checkbox', { name: 'GitHub' }));
    const tracker = within(dialog).getByRole('checkbox', { name: 'Issue tracker' });
    expect(tracker).toBeDisabled();
    expect(tracker).toHaveAccessibleDescription(/needs your credential/);
    expect(
      within(dialog).getByRole('link', { name: 'Add a credential for Issue tracker' }),
    ).toBeInTheDocument();
    expect(await axeViolations(dialog)).toEqual([]);
    await user.keyboard('{Escape}');
    expect(await chip('Connectors')).toHaveTextContent(/^1 connector$/);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(bodies(server)).toMatchObject([{ connectorIds: [CONNECTOR_IDS.github] }]);
    });
  });

  it('leaves out the project where there is only one, and still sends it', async () => {
    const [only] = projects(0);
    const { server, user } = open(
      serverFor()
        .on(PROJECTS, () => page([only]))
        .on(CREATE, () => apiError(409, 'quota_exceeded')),
    );
    await chip('Compute provider');
    expect(screen.queryByRole('button', { name: /^Project:/ })).toBeNull();
    await user.type(await composer(), 'Hello{Enter}');
    await waitFor(() => {
      expect(bodies(server)).toMatchObject([{ projectId: only?.id }]);
    });
  });
});

describe('the secrets', () => {
  const offers = (server: FakeServer) =>
    server.on(`GET ${ORG}/secret-bindings`, ({ query }) =>
      page(secretBindings(0).filter((item) => [null, query.get('projectId')].includes(item.projectId))),
    );

  it('of the project can be chosen for the first message', async () => {
    const { server, user } = open(
      offers(serverFor('member')).on(CREATE, () =>
        apiError(409, 'conflict', 'the connection "Production database" is disabled'),
      ),
    );
    await user.type(await composer(), 'Hello');
    expect(await chip('Connections')).toHaveTextContent('2 connections');
    await user.click(await chip('Connections'));
    const secrets = await screen.findByRole('dialog', { name: 'Connections' });
    const defaults = within(secrets).getByRole('list', { name: 'Given to every session' });
    const deploy = within(defaults).getByRole('checkbox', { name: /^DEPLOY_TOKEN/ });
    expect(deploy).toBeChecked();
    await user.click(deploy);
    expect(deploy).not.toBeChecked();
    expect(within(secrets).getByRole('checkbox', { name: /^REGISTRY_KEY/ })).toBeDisabled();
    await user.click(within(secrets).getByRole('checkbox', { name: /^PGPASSWORD, PGUSER/ }));
    expect(await axeViolations(secrets)).toEqual([]);
    await user.keyboard('{Escape}');
    // One that does not work is no reason not to start, and nobody has to find out later.
    expect(await chip('Connections')).toHaveAccessibleName(
      'Connections: 2 connections. Connection “Production database” does not work: Vault refused the credential',
    );
    await user.click(await composer());
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('"Production database" is disabled');
    expect(await chip('Connections')).toHaveAttribute('data-invalid');
    expect(bodies(server)).toMatchObject([
      { secretBindingIds: [BINDING_IDS.database], leftOutSecretBindingIds: [BINDING_IDS.deploy] },
    ]);
    // They belong to a project.
    await pick(user, 'Project', 'Platform');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Connections: 2 connections' })).toBeInTheDocument();
    });
  });
});

it('asks for nothing that nobody has to choose: no title, no list of limits', async () => {
  const { server, user } = open(serverFor().on(CREATE, () => apiError(409, 'quota_exceeded')));
  await chip('Compute provider');
  expect(screen.queryByRole('button', { name: /^(More options|Secrets)/ })).toBeNull();
  await user.type(await composer(), 'Name it after this{Enter}');
  await waitFor(() => {
    expect(server.callsTo(CREATE)).toHaveLength(1);
  });
  expect(bodies(server)[0]).not.toHaveProperty('title');
});

describe('what is missing is solved in place', () => {
  const bare = () =>
    harnesses([]).map((harness): HarnessView => ({ ...harness, enabled: harness.kind === 'codex' }));

  it('an account: Enter leads to the dialog, and the text stays', async () => {
    const own = { ...(harnessAccounts(0)[0] as never as object), harness: 'codex', label: 'My plan' };
    let connected = false;
    const { server, user } = open(
      serverFor()
        .on(HARNESSES, () => page(connected ? bare().map((item) => ({ ...item, accounts: [own] })) : bare()))
        .on(`POST ${ORG}/harness-accounts`, () => {
          connected = true;
          return Response.json(own, { status: 201 });
        })
        .on(CREATE, () => apiError(409, 'quota_exceeded')),
    );
    expect(await chip('Agent')).toHaveTextContent('Connect Codex');
    await user.type(await composer(), 'Hello{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Add a harness account' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Label' }), 'My plan');
    await user.type(
      within(dialog).getByLabelText(/^API key/, { selector: 'input[type=password], textarea' }),
      'synthetic-key-for-tests',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add account' }));
    await waitFor(async () => {
      expect(await composer()).toHaveFocus();
    });
    expect(await composer()).toHaveValue('Hello');
    await waitFor(async () => {
      expect(await chip('Agent')).toHaveTextContent('Codex · GPT-6.3-Astra');
    });
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(bodies(server)).toMatchObject([{ harness: 'codex', firstMessage: 'Hello' }]);
    });
  });

  it('choosing a harness without an account asks to connect one', async () => {
    const { user } = open(serverFor());
    await pickAgent(user, /^Codex/);
    const dialog = await screen.findByRole('dialog', { name: 'Add a harness account' });
    expect(within(dialog).getByRole('combobox', { name: 'Harness' })).toHaveTextContent('Codex');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(await chip('Agent')).toHaveTextContent('Claude Code');
    expect(await composer()).toHaveFocus();
  });

  it('a project: an admin creates it, a member is told whom to ask', async () => {
    const created = { ...projects(0)[1], id: COLLEAGUE_ID, name: 'Data & Reports', slug: 'data-reports' };
    let exists = false;
    const server = serverFor()
      .on(PROJECTS, () => page(exists ? [created] : []))
      .on(`POST ${ORG}/projects`, () => {
        exists = true;
        return Response.json(created, { status: 201 });
      })
      .on(CREATE, () => apiError(409, 'quota_exceeded'));
    const { user, unmount } = open(server);
    await user.type(await composer(), 'Hello');
    await user.click(await screen.findByRole('button', { name: 'Project: Create a project' }));
    await user.click(await screen.findByRole('button', { name: 'Create project' }));
    expect(await screen.findByText('Enter a name.')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Data & Reports');
    await user.click(screen.getByRole('button', { name: 'Create project' }));
    // Chosen, and as the only one not worth a control.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /^Project:/ })).toBeNull();
    });
    expect(await composer()).toHaveValue('Hello');
    await waitFor(async () => {
      expect(await composer()).toHaveFocus();
    });
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(bodies(server)).toMatchObject([{ projectId: created.id }]);
    });
    expect(server.callsTo(`POST ${ORG}/projects`)[0]?.body).toEqual({
      name: 'Data & Reports',
      slug: 'data-reports',
    });
    unmount();

    const member = open(serverFor('member').on(PROJECTS, () => page([])));
    expect(await screen.findByText('There is no project yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create a project/ })).toBeNull();
    await member.user.type(await composer(), 'Hello{Enter}');
    expect(await composer()).toHaveValue('Hello');
    expect(member.server.callsTo(CREATE)).toEqual([]);
  });

  it.each([
    ['admin', true],
    ['member', false],
  ] as const)('a provider: a %s can enable one: %s', async (role, canManage) => {
    const { server, user } = open(
      serverFor(role).on(PROFILES, () =>
        Response.json({ items: [], nextCursor: null, offeredKinds: [], removing: [] }),
      ),
    );
    expect(await screen.findByText('No compute provider is enabled')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Compute providers' }) !== null).toBe(canManage);
    expect(screen.queryByText(/Ask an administrator/) === null).toBe(canManage);
    await user.type(await composer(), 'Hello{Enter}');
    expect(server.callsTo(CREATE)).toEqual([]);
  });

  it('what could not be loaded is asked for again', async () => {
    let fails = true;
    const { user } = open(
      serverFor().on(HARNESSES, () =>
        fails ? apiError(500, 'internal', 'The database is resting.') : page(harnesses(harnessAccounts(0))),
      ),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('The database is resting.');
    await user.type(await composer(), 'Hello{Enter}');
    expect(await composer()).toHaveValue('Hello');
    fails = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await chip('Agent')).toHaveTextContent('Claude Code');
  });
});

it('tells a viewer why not', async () => {
  const { container } = open(serverFor('viewer'));
  expect(await screen.findByRole('heading', { name: "You don't have permission" })).toBeInTheDocument();
  expect(await axeViolations(container)).toEqual([]);
});

describe('the shortcut', () => {
  // With Option, a Mac types another character: only the position of the key counts.
  const press = (change: KeyboardEventInit = {}, target: Element = document.body) =>
    fireEvent.keyDown(target, { code: 'KeyN', key: '˜', altKey: true, shiftKey: true, ...change });

  it('opens a new chat from every page', async () => {
    const { router } = renderApp('/o/acme/sessions', serverFor());
    const [link] = await screen.findAllByRole('link', { name: 'New chat' });
    expect(link).toHaveAttribute('aria-keyshortcuts', 'Alt+Shift+N');
    expect(link).toHaveTextContent('Alt+Shift+N');
    press({ metaKey: true });
    press({ shiftKey: false });
    expect(router.state.location.pathname).toBe('/o/acme/sessions');
    press();
    await waitFor(async () => {
      expect(await composer()).toHaveFocus();
    });
    expect(router.state.location.pathname).toBe('/o/acme/new');
  });

  it('is not for the terminal, nor for someone who may not start', async () => {
    const { router, unmount } = renderApp('/o/acme/sessions', serverFor());
    await screen.findAllByRole('link', { name: 'New chat' });
    const terminal = document.createElement('div');
    terminal.className = 'xterm';
    document.body.append(terminal);
    press({}, terminal);
    terminal.remove();
    expect(router.state.location.pathname).toBe('/o/acme/sessions');
    unmount();
    const viewer = renderApp('/o/acme/sessions', serverFor('viewer'));
    await screen.findByRole('heading', { level: 1, name: 'All sessions' });
    press();
    expect(viewer.router.state.location.pathname).toBe('/o/acme/sessions');
  });
});
