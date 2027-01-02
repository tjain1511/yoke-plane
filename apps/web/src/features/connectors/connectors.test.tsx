import type { ConnectorDetail, Me, Role } from '@yoke/contracts';
import { ConnectorDetail as Detail } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONNECTOR_IDS,
  connectorDetails,
  createDemoConnectors,
  listConnectors,
} from '../../demo/demo-connectors.ts';
import { ME } from '../../demo/demo-data.ts';
import { apiError, deferred, FakeServer, type RecordedCall } from '../../testing/fake-server.ts';
import { kept } from '../../testing/kept.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { answerSettings, CONNECTORS } from '../../testing/settings-answers.ts';
import { connectorNames, toolLabel } from './connectors.ts';
// Loaded before the first test, see `renderApp`.
import './connector-page.tsx';
import './connectors-page.tsx';
import './new-connector-page.tsx';

const PAGES = '/o/acme/settings/connectors';
const API = '/api/v1/orgs/acme/connectors';
const SECRET = 'synthetic-credential-0123456789';

const signedInAs = (role: Role): Me => ({
  ...ME,
  activeOrganizationSlug: 'acme',
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});
const details = connectorDetails(Date.now());
const [github, tracker, wiki, notes] = details;
if (!github || !tracker || !wiki || !notes) throw new Error('no examples');

/** Shows the pages, with the demo's catalogue behind them unless a test answers itself. */
function open(
  path: string,
  role: Role = 'admin',
  change: (all: ConnectorDetail[]) => ConnectorDetail[] = (all) => all,
) {
  const connectors = change(details);
  const server = answerSettings(new FakeServer(signedInAs(role)), { connectors });
  for (const connector of connectors) server.on(`GET ${API}/${connector.id}`, () => Response.json(connector));
  return { server, ...renderApp(`${PAGES}${path}`, server) };
}
/** Answers a command as the demo does. */
const demo = createDemoConnectors(Date.now());
const demoAnswer =
  (method: string, id: string, action?: string) =>
  ({ body }: RecordedCall) =>
    demo.route(method, ['connectors', id, ...(action ? [action] : [])], body) ?? apiError(500, 'internal');

const heading = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name });
const bodies = (calls: RecordedCall[]) => calls.map(({ body }) => body);

const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
afterEach(() => {
  expect(JSON.stringify(logged.map((spy) => spy.mock.calls))).not.toContain(SECRET);
});

describe('a connector that a plugin needs', () => {
  it('has the plugin to turn off instead of a button of its own, and no default of "Deny"', async () => {
    const board = details.find(({ plugin }) => plugin !== null);
    if (!board?.plugin) throw new Error('no example');
    const { user, container } = open(`/${board.id}`);
    expect(await screen.findByText('Required by the plugin delivery')).toBeInTheDocument();
    for (const name of ['Disable', 'Delete']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open the plugin' })).toHaveAttribute(
      ...['href', `/o/acme/settings/plugins/${board.plugin.id}`],
    );
    expect(screen.getByRole('link', { name: /Set up its sign-in/ })).toHaveAttribute(
      'href',
      expect.stringContaining(`/connectors/new?plugin=${board.plugin.id}&server=board`),
    );
    await user.click(screen.getByRole('combobox', { name: 'Default for tools' }));
    expect(screen.getByRole('option', { name: 'Deny' })).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('the catalogue', () => {
  it('shows a placeholder, then what each connector is and whether one can use it', async () => {
    const answer = deferred<Response>();
    const server = answerSettings(new FakeServer());
    const list = await server.fetch(API, {});
    server.on(CONNECTORS, () => answer.promise);
    const { container } = renderApp(PAGES, server);
    expect(await screen.findByText('Loading the page')).toBeInTheDocument();
    answer.resolve(list);
    const rows = within(await screen.findByRole('list', { name: 'Connectors' })).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^GitHubSharedEnabledTools changed.*HTTP.*5 tools/),
      expect.stringMatching(/^Issue trackerSharedEnabledCredential missing.*2 tools/),
      expect.stringMatching(/^Team wikiSharedEnabled/),
      expect.stringMatching(/^My notesPersonalDisabledLast refresh failed.*Tools not listed yet/),
      expect.stringMatching(/^Customer databaseSharedEnabledSign-in ended/),
      expect.stringMatching(/^Design filesSharedEnabled/),
      expect.stringMatching(/^Team calendarSharedEnabledNot signed in/),
      expect.stringMatching(/^SketchbookSharedEnabled.*2 tools/),
      expect.stringMatching(/^Delivery boardShared.*Of the plugin delivery/),
    ]);
    expect(rows[1]).not.toHaveTextContent('Tools changed');
    expect(screen.getByRole('link', { name: 'GitHub' })).toHaveAttribute(
      'href',
      `${PAGES}/${CONNECTOR_IDS.github}`,
    );
    expect(await axeViolations(container)).toEqual([]);
  });

  it('renames from the menu of a row, for those who may change it', async () => {
    const { server, user } = open('', 'member', ([first, second, ...others]) =>
      first && second ? [{ ...first, manageable: false }, second, ...others] : [],
    );
    const label = `More options for ${tracker.displayName}`;
    const menu = await screen.findByRole('button', { name: label });
    expect(screen.queryByRole('button', { name: 'More options for GitHub' })).toBeNull();
    await user.click(menu);
    await user.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    await screen.findByRole('dialog', { name: `Rename ${tracker.displayName}` });
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(menu).toHaveFocus();
    });

    await user.click(menu);
    await user.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    const renamed = { ...tracker, displayName: 'Tickets' };
    server
      .on(`PATCH ${API}/${tracker.id}`, () => Response.json(renamed))
      .on(CONNECTORS, () => Response.json(listConnectors([renamed])));
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Tickets{Enter}');
    expect(await screen.findByRole('link', { name: 'Tickets' })).toBeInTheDocument();
    expect(server.callsTo(`PATCH ${API}/${tracker.id}`)[0]?.body).toEqual({ displayName: 'Tickets' });
  });

  it('shows past calls under the new name', () => {
    const names = connectorNames([{ name: 'tracker', displayName: 'Tickets' }]);
    const called = { connector: 'Tickets', tool: 'find' };
    expect(toolLabel({ connector: 'yoke', tool: 'tracker__find' }, names)).toEqual(called);
    expect(toolLabel({ connector: 'tracker', tool: 'find' }, names)).toEqual(called);
  });

  it('invites to add one when there are none', async () => {
    const { container } = open('', 'member', () => []);
    expect(await screen.findByRole('heading', { name: 'No connector yet' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Add connector' })).toHaveLength(1);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('explains a failure and tries again', async () => {
    const server = answerSettings(new FakeServer()).on(CONNECTORS, () =>
      apiError(500, 'internal', 'The database is resting.'),
    );
    const { user, container } = renderApp(PAGES, server);
    expect(await screen.findByRole('alert')).toHaveTextContent('The database is resting.');
    expect(await axeViolations(container)).toEqual([]);
    answerSettings(server);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('list', { name: 'Connectors' })).toBeInTheDocument();
  });

  it.each(['', '/new', `/${CONNECTOR_IDS.github}`])('is closed to viewers at %s', async (path) => {
    const { server, container } = open(path, 'viewer');
    expect(await screen.findByRole('heading', { name: "You don't have permission" })).toBeInTheDocument();
    expect(server.calls.filter(({ route }) => route.includes('/connectors'))).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('adding a connector', () => {
  const CREATE = `POST ${API}`;
  const step = (name: string | RegExp) => screen.findByRole('heading', { level: 2, name });
  const proceed = () => screen.getByRole('button', { name: 'Continue' });

  it('goes from the address to the tools, and keeps the credential nowhere', async () => {
    const { server, user, router, queryClient, container } = open('/new', 'member');
    const created = Detail.parse({
      ...tracker,
      name: 'my-tracker',
      displayName: 'My tracker',
      scope: 'personal',
      auth: 'bearer_token',
      headerName: null,
      tools: [],
      discovery: { ...tracker.discovery, toolCount: 0, refreshedAt: null, changes: null },
    });
    let stored = created;
    const store = (next: ConnectorDetail, status = 200) => {
      stored = next;
      return Response.json(stored, { status });
    };
    server.on(CREATE, () => store(created, 201)).on(`GET ${API}/${created.id}`, () => Response.json(stored));

    await step('Who can use it?');
    expect(screen.getByRole('radio', { name: 'Only me' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Everyone in the organization' })).toBeDisabled();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(proceed());

    expect(await step('Where is the server?')).toHaveFocus();
    expect(screen.queryByRole('radio', { name: 'Command on the gateway' })).toBeNull();
    await user.click(proceed());
    const address = screen.getByRole('textbox', { name: 'Address' });
    expect(address).toHaveAccessibleDescription(/Enter the address of the MCP server\./);
    await user.type(address, 'https://user:pass@tracker.example.test/mcp');
    await user.click(proceed());
    expect(address).toHaveAccessibleDescription(/Must not contain a user name/);
    await user.clear(address);
    await user.type(address, 'https://tracker.example.test/mcp');
    expect(await axeViolations(container)).toEqual([]);
    await user.click(proceed());

    await step('How does it sign in?');
    expect(screen.getByRole('radio', { name: 'OAuth' })).toBeEnabled();
    await user.click(screen.getByRole('radio', { name: 'Header with a key' }));
    await user.click(proceed());
    expect(screen.getByRole('textbox', { name: 'Name of the header' })).toBeInvalid();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('radio', { name: 'Bearer token' }));
    await user.click(proceed());

    await step('What is it called?');
    const short = screen.getByRole('textbox', { name: 'Short name' });
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'My Tracker!');
    expect(short).toHaveValue('my-tracker');
    await user.clear(short);
    await user.type(short, 'my_tracker');
    await user.click(screen.getByRole('button', { name: 'Create connector' }));
    expect(short).toHaveAccessibleDescription(/lower-case letters, digits and inner hyphens/);
    expect(server.callsTo(CREATE)).toEqual([]);
    await user.clear(short);
    await user.type(short, 'my-tracker');
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Create connector' }));

    expect(await step('Your credential for My tracker')).toHaveFocus();
    expect(router.state.location.search).toEqual({ connector: created.id });
    expect(server.callsTo(CREATE)[0]?.body).toEqual({
      scope: 'personal',
      auth: 'bearer_token',
      displayName: 'My Tracker!',
      name: 'my-tracker',
      credentialMode: 'per_user',
      // Left out, so that the API applies the organization's default from the settings.
      transport: 'http',
      url: 'https://tracker.example.test/mcp',
    });
    expect(server.callsTo(CREATE)[0]?.headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);

    const withCredential = { ...created, needsCredential: false, credential: github.credential };
    server.on(`PUT ${API}/${created.id}/credential`, () => store(withCredential));
    const field = screen.getByLabelText(/^Your credential/);
    expect(field).toHaveAttribute('type', 'password');
    expect(await axeViolations(container)).toEqual([]);
    await user.type(field, SECRET);
    await user.click(proceed());
    await step('Ask My tracker for its tools');
    expect(bodies(server.callsTo(`PUT ${API}/${created.id}/credential`))).toEqual([{ credential: SECRET }]);
    expect(kept(queryClient)).not.toContain(SECRET);
    expect(router.state.location.href).not.toContain(SECRET);

    const REFRESH = `POST ${API}/${created.id}/refresh`;
    const problem = 'the connector refused the credential (status 401)';
    server.on(REFRESH, () => store({ ...withCredential, discovery: { ...created.discovery, problem } }));
    await user.click(screen.getByRole('button', { name: 'Refresh tools' }));
    expect(await screen.findByText(problem)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    server.on(REFRESH, () =>
      store({ ...withCredential, tools: tracker.tools, discovery: tracker.discovery }),
    );
    await user.click(screen.getByRole('button', { name: 'Refresh tools' }));
    await step('My tracker is ready');
    expect(screen.getByRole('list', { name: 'Tools' })).toHaveTextContent('list_tasksmove_task');
    expect(screen.getByRole('link', { name: 'Open the connector' })).toHaveAttribute(
      'href',
      `${PAGES}/${created.id}`,
    );
    expect(await axeViolations(container)).toEqual([]);
  }, 40_000);

  it('lets an admin share a command, with a warning, when the installation allows it', async () => {
    const { server, user, container } = open('/new');
    server.on(CREATE, () => apiError(422, 'connector_not_allowed', 'commands are turned off'));
    await step('Who can use it?');
    await user.click(screen.getByRole('radio', { name: 'Everyone in the organization' }));
    await user.click(screen.getByRole('radio', { name: 'One for the organization' }));
    await user.click(proceed());
    await user.click(await screen.findByRole('radio', { name: 'Command on the gateway' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/runs without a sandbox.*host of the gateway/);
    await user.type(screen.getByRole('textbox', { name: 'Command' }), 'node');
    await user.type(screen.getByRole('textbox', { name: 'Arguments' }), 'server.mjs{Enter}--fast');
    await user.type(screen.getByRole('textbox', { name: 'Variables' }), 'MODE=a=b');
    expect(await axeViolations(container)).toEqual([]);
    await user.click(proceed());
    await user.type(await screen.findByRole('textbox', { name: 'Name of the variable' }), 'API_TOKEN');
    await user.click(proceed());
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Local tool');
    await user.click(screen.getByRole('button', { name: 'Create connector' }));
    // Back at the step where the refusal belongs.
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Command' })).toHaveAccessibleDescription(
        'Commands are turned off.',
      );
    });
    expect(server.callsTo(CREATE)[0]?.body).toMatchObject({
      scope: 'organization',
      credentialMode: 'shared',
      transport: 'stdio',
      command: 'node',
      args: ['server.mjs', '--fast'],
      environment: { MODE: 'a=b' },
      credentialVariable: 'API_TOKEN',
    });
  });

  it('does not offer commands when the installation does not', async () => {
    const { server, user } = open('/new');
    server.on(CONNECTORS, () =>
      Response.json({ items: [], nextCursor: null, offeredTransports: ['http'], offeredHarnesses: [] }),
    );
    await step('Who can use it?');
    await user.click(screen.getByRole('radio', { name: 'Everyone in the organization' }));
    await user.click(proceed());
    await screen.findByRole('textbox', { name: 'Address' });
    expect(screen.queryByRole('radio', { name: 'Command on the gateway' })).toBeNull();
  });

  it.each([
    [
      'conflict',
      409,
      'a connector with this name already exists',
      'Short name',
      /A connector with this name already exists\./,
    ],
    [
      'connector_not_allowed',
      422,
      'the address has to start with https://',
      'Address',
      /The address has to start with https/,
    ],
  ] as const)('puts the refusal %s where it can be corrected', async (code, status, said, field, shown) => {
    const { server, user } = open('/new', 'member');
    server.on(CREATE, () => apiError(status, code, said));
    await step('Who can use it?');
    await user.click(proceed());
    await user.type(await screen.findByRole('textbox', { name: 'Address' }), 'http://a.test/mcp');
    await user.click(proceed());
    await user.click(await screen.findByRole('radio', { name: 'No sign-in' }));
    await user.click(proceed());
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'A');
    await user.click(screen.getByRole('button', { name: 'Create connector' }));
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: field })).toHaveAccessibleDescription(shown);
    });
  });
});

describe('a connector', () => {
  const rulesOf = (id: string) => `PUT ${API}/${id}/tool-rules`;
  const row = async (name: string) => {
    const table = await screen.findByRole('table', { name: 'Tools' });
    const found = within(table).getByText(name, { exact: true }).closest('tr');
    if (!found) throw new Error(`no row for ${name}`);
    return within(found);
  };

  it('shows an admin the connection, the changes and the rule behind every tool', async () => {
    const { container } = open(`/${github.id}`);
    await heading(/^GitHub/);
    expect(screen.getByLabelText('Connection')).toHaveTextContent('https://mcp.github.example.test/mcp');
    const changes = screen.getByRole('heading', { name: 'What the last refresh changed' }).parentElement
      ?.parentElement;
    expect(changes).toHaveTextContent('Addedmerge_pull_requestRemovedclose_milestoneChangedcreate_issue');
    const search = await row('search_code');
    expect(search.getByText('Read-only')).toBeInTheDocument();
    expect(search.getByText('Allow')).toBeInTheDocument();
    expect(search.getByText('Read-only tools are allowed')).toBeInTheDocument();
    expect((await row('create_issue')).getByText('Default of the connector')).toBeInTheDocument();
    const push = await row('force_push');
    expect(push.getByRole('combobox', { name: 'Rule for force_push' })).toHaveTextContent('Deny');
    expect(push.getByRole('checkbox', { name: 'Lock the rule for force_push' })).toBeChecked();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('lets an admin change the default, the rules and the locks', async () => {
    const { server, user } = open(`/${github.id}`);
    const id = github.id;
    server
      .on(rulesOf(id), demoAnswer('PUT', id, 'tool-rules'))
      .on(`PATCH ${API}/${id}`, demoAnswer('PATCH', id));
    const issue = await row('create_issue');
    expect(issue.getByRole('checkbox', { name: 'Lock the rule for create_issue' })).toBeDisabled();
    await user.click(issue.getByRole('combobox', { name: 'Rule for create_issue' }));
    await user.click(await screen.findByRole('option', { name: 'Deny' }));
    await waitFor(async () => {
      expect((await row('create_issue')).getByText('Rule for this tool')).toBeInTheDocument();
    });
    await user.click(
      (await row('create_issue')).getByRole('checkbox', { name: 'Lock the rule for create_issue' }),
    );
    await waitFor(async () => {
      expect(
        (await row('create_issue')).getByRole('checkbox', { name: 'Lock the rule for create_issue' }),
      ).toBeChecked();
    });
    // A lock goes with a rule that has nothing to lock.
    await user.click((await row('create_issue')).getByRole('combobox', { name: 'Rule for create_issue' }));
    await user.click(await screen.findByRole('option', { name: 'Allow' }));
    await waitFor(() => {
      expect(bodies(server.callsTo(rulesOf(id)))).toEqual([
        { level: 'connector', tool: 'create_issue', effect: 'deny', locked: false },
        { level: 'connector', tool: 'create_issue', effect: 'deny', locked: true },
        { level: 'connector', tool: 'create_issue', effect: 'allow', locked: false },
      ]);
    });

    await user.click(screen.getByRole('switch', { name: 'Lock for members' }));
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'Lock for members' })).toBeChecked();
    });
    await user.click(screen.getByRole('combobox', { name: 'Default for tools' }));
    expect(await screen.findByRole('option', { name: 'Allow' })).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('option', { name: 'Deny' }));
    await waitFor(() => {
      expect(bodies(server.callsTo(`PATCH ${API}/${id}`))).toEqual([
        { policy: { defaultEffect: 'ask', allowReadOnly: true, locked: true } },
        { policy: { defaultEffect: 'deny', allowReadOnly: true, locked: true } },
      ]);
    });
  });

  it('saves every rule for the tools of a personal connector, also two in quick succession', async () => {
    const mine = { ...tracker, scope: 'personal', needsCredential: false } as const;
    const { server, user } = open(`/${mine.id}`, 'member', () => [mine]);
    const first = deferred<Response>();
    const saved = (connector: 'allow' | 'deny') => {
      const change = (tool: (typeof mine.tools)[number]) =>
        tool.name === 'move_task'
          ? {
              ...{ ...tool, effect: connector, decidedBy: 'connector' as const },
              ...{ modes: { plan: 'deny' as const, ask: connector, auto: connector } },
              rules: { connector: { effect: connector, locked: false }, user: null },
            }
          : tool;
      return Response.json({ ...mine, tools: mine.tools.map(change) });
    };
    const answers = [() => first.promise, () => saved('allow')];
    server.on(rulesOf(mine.id), () => answers.shift()?.() ?? apiError(500, 'internal'));
    // What the page says of the tool is what happens, in every mode.
    expect((await row('move_task')).getByText('Ask')).toBeInTheDocument();
    expect((await row('move_task')).getByText('In Plan: Deny')).toBeInTheDocument();
    expect((await row('list_tasks')).queryByText(/^In /)).toBeNull();
    expect(screen.queryByText('Rule for you')).toBeNull();

    const choose = async (effect: string) => {
      await user.click((await row('move_task')).getByRole('combobox', { name: 'Rule for move_task' }));
      await user.click(await screen.findByRole('option', { name: effect }));
      expect((await row('move_task')).getByRole('combobox')).toHaveTextContent(effect);
    };
    await choose('Deny');
    // The first one is still on its way.
    await choose('Allow');
    expect(server.callsTo(rulesOf(mine.id))).toHaveLength(1);
    first.resolve(saved('deny'));
    await waitFor(() => {
      expect(bodies(server.callsTo(rulesOf(mine.id)))).toEqual([
        { level: 'connector', tool: 'move_task', effect: 'deny', locked: false },
        { level: 'connector', tool: 'move_task', effect: 'allow', locked: false },
      ]);
    });
    expect(await (await row('move_task')).findByText('Rule for this tool')).toBeInTheDocument();
    expect((await row('move_task')).getByRole('combobox')).toHaveTextContent('Allow');
  });

  it('keeps a choice for all tools when the next one follows at once', async () => {
    const mine = { ...tracker, scope: 'personal', needsCredential: false } as const;
    const { server, user } = open(`/${mine.id}`, 'member', () => [mine]);
    const first = deferred<Response>();
    const PATCH = `PATCH ${API}/${mine.id}`;
    const denied = { defaultEffect: 'deny', allowReadOnly: false, locked: false } as const;
    const both = { ...denied, allowReadOnly: true };
    const answers = [() => first.promise, () => Response.json({ ...mine, policy: both })];
    server.on(PATCH, () => answers.shift()?.() ?? apiError(500, 'internal'));
    await user.click(await screen.findByRole('combobox', { name: 'Default for tools' }));
    await user.click(await screen.findByRole('option', { name: 'Deny' }));
    await user.click(screen.getByRole('switch', { name: 'Allow read-only tools' }));
    first.resolve(Response.json({ ...mine, policy: denied }));
    await waitFor(() => {
      expect(bodies(server.callsTo(PATCH))).toEqual([{ policy: denied }, { policy: both }]);
    });
  });

  it('lets a member only be stricter under a lock, and change nothing for others', async () => {
    const asMember = (all: ConnectorDetail[]) => all.map((item) => ({ ...item, manageable: false }));
    const { server, user, container } = open(`/${github.id}`, 'member', asMember);
    server.on(rulesOf(github.id), () => apiError(403, 'forbidden', 'You are not allowed to do that.'));
    await heading(/^GitHub/);
    for (const name of ['Rename', 'Disable', 'Delete'])
      expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByRole('combobox', { name: /^Rule for/ })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    const own = (await row('merge_pull_request')).getByRole('combobox', {
      name: 'Your own rule for merge_pull_request',
    });
    await user.click(own);
    const options = await screen.findAllByRole('option');
    expect(options.map((item) => [item.textContent, item.getAttribute('aria-disabled') === 'true'])).toEqual([
      ['No rule', false],
      ['Allow', true],
      ['Ask', true],
      ['Deny', false],
    ]);
    await user.click(screen.getByRole('option', { name: 'Deny' }));
    expect(await screen.findByText('The rule was not changed')).toBeInTheDocument();
    expect(bodies(server.callsTo(rulesOf(github.id)))).toEqual([
      { level: 'user', tool: 'merge_pull_request', effect: 'deny', locked: false },
    ]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('replaces and removes a credential, and never shows or keeps it', async () => {
    const { server, user, queryClient } = open(`/${github.id}`, 'member');
    const PUT = `PUT ${API}/${github.id}/credential`;
    const REMOVE = `DELETE ${API}/${github.id}/credential`;
    server.on(PUT, () => apiError(503, 'internal', 'The key store is away.'));
    await user.click(await screen.findByRole('button', { name: 'Replace credential' }));
    const dialog = await screen.findByRole('dialog', { name: 'Replace the credential for GitHub' });
    const field = within(dialog).getByLabelText(/^Your credential/);
    const submit = within(dialog).getByRole('button', { name: 'Replace' });
    await user.click(submit);
    expect(await within(dialog).findByText('Paste the credential.')).toBeInTheDocument();
    await user.type(field, SECRET);
    expect(await axeViolations(dialog)).toEqual([]);
    await user.click(submit);
    expect(await within(dialog).findByText('The key store is away.')).toBeInTheDocument();
    expect(field).toHaveValue('');
    expect(kept(queryClient)).not.toContain(SECRET);

    server.on(PUT, demoAnswer('PUT', github.id, 'credential'));
    await user.type(field, SECRET);
    await user.click(submit);
    expect(await screen.findByText('The credential for GitHub was replaced')).toBeInTheDocument();
    expect(kept(queryClient)).not.toContain(SECRET);

    server.on(REMOVE, demoAnswer('DELETE', github.id, 'credential'));
    await user.click(screen.getByRole('button', { name: 'Remove credential' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent(/next call of your running sessions.*is refused/);
    expect(await axeViolations(confirm)).toEqual([]);
    await user.click(within(confirm).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByRole('button', { name: 'Add credential' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh tools' })).toBeDisabled();
  });

  it.each([
    ['admin', true],
    ['member', false],
  ] as const)('shows an %s whose credential a shared one is, changeable: %s', async (role, manageable) => {
    const { container } = open(`/${wiki.id}`, role, (all) => all.map((item) => ({ ...item, manageable })));
    expect(
      await screen.findByRole('heading', { name: 'Credential of the organization' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Replace credential' }) !== null).toBe(manageable);
    expect(screen.queryByText('Administrators manage this credential.') !== null).toBe(!manageable);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('shows why the tools could not be listed, and has one rule per tool when it is personal', async () => {
    const personal = { ...notes, status: 'active' as const, tools: tracker.tools };
    const { server, user } = open(`/${notes.id}`, 'member', () => [personal]);
    expect(await screen.findByText('the connector answered with status 502')).toBeInTheDocument();
    const columns = screen.getAllByRole('columnheader').map(({ textContent }) => textContent);
    expect(columns).toEqual(['Tool', 'Your agent', 'Rule']);
    expect(screen.queryByRole('switch', { name: 'Lock for members' })).toBeNull();
    const answer = deferred<Response>();
    server.on(`POST ${API}/${notes.id}/refresh`, () => answer.promise);
    await user.click(screen.getByRole('button', { name: 'Refresh tools' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Asking My notes for its tools');
    answer.resolve(apiError(409, 'conflict', 'add a credential for the connector first'));
    expect(await screen.findByText('add a credential for the connector first')).toBeInTheDocument();
  });

  it('is renamed in a dialog that says what stays', async () => {
    const RENAME = `PATCH ${API}/${github.id}`;
    const { server, user } = open(`/${github.id}`);
    server.on(RENAME, () => apiError(403, 'forbidden', 'you may not change this connector'));
    await user.click(await screen.findByRole('button', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename GitHub' });
    expect(dialog).toHaveTextContent(/Agents still call its tools github__…/);
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    expect(name).toHaveValue('GitHub');
    await user.clear(name);
    await user.keyboard('{Enter}');
    expect(await within(dialog).findByText('Enter a name.')).toBeInTheDocument();
    expect(server.callsTo(RENAME)).toEqual([]);

    await user.type(name, ' Code host {Enter}');
    expect(await within(dialog).findByText('You may not change this connector.')).toBeInTheDocument();
    expect(await axeViolations(dialog)).toEqual([]);
    server.on(RENAME, demoAnswer('PATCH', github.id));
    await user.keyboard('{Enter}');
    expect(await heading(/^Code host/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(server.callsTo(RENAME).at(-1)?.body).toEqual({ displayName: 'Code host' });
    expect(screen.getByText('GitHub is now called Code host')).toBeInTheDocument();
    // What agents use is still there to be read.
    expect(screen.getByText('github__…')).toBeInTheDocument();
  });

  it('says what happens to running sessions before it is disabled or deleted', async () => {
    const { server, user, router } = open(`/${github.id}`);
    server
      .on(`PATCH ${API}/${github.id}`, ({ body }) =>
        Response.json({ ...github, ...(body as { status: 'active' | 'disabled' }) }),
      )
      .on(`DELETE ${API}/${github.id}`, () => new Response(null, { status: 204 }));
    await user.click(await screen.findByRole('button', { name: 'Disable' }));
    let dialog = await screen.findByRole('alertdialog', { name: 'Disable GitHub?' });
    expect(dialog).toHaveTextContent('Running sessions that use it lose it on their next call');
    expect(await axeViolations(dialog)).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Disable' }));
    expect(await screen.findByText(/Every call is refused/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh tools' })).toBeDisabled();
    expect(screen.getByText('Enable the connector first.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enable' }));
    await waitFor(() => {
      expect(screen.queryByText(/Every call is refused/)).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    dialog = await screen.findByRole('alertdialog', { name: 'Delete GitHub?' });
    expect(dialog).toHaveTextContent('Running sessions that use it lose it on their next call');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(PAGES);
    });
  });

  it('that does not exist, or belongs to someone else, is not found', async () => {
    const id = '00000000-0000-4000-8000-00000000dead';
    const { server, container } = open(`/${id}`);
    server.on(`GET ${API}/${id}`, () => apiError(404, 'not_found'));
    expect(await heading('Connector not found')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });
});
