import type { Me, PluginView, Role } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { CONNECTOR_IDS } from '../../demo/demo-connectors.ts';
import { ME } from '../../demo/demo-data.ts';
import { createDemoPlugins, PLUGIN_IDS, pluginViews } from '../../demo/demo-plugins.ts';
import { apiError, FakeServer, type RecordedCall } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { answerSettings } from '../../testing/settings-answers.ts';
// Loaded before the first test, see `renderApp`.
import './new-plugin-page.tsx';
import './plugin-page.tsx';
import './plugins-page.tsx';

const PAGES = '/o/acme/settings/plugins';
const API = '/api/v1/orgs/acme/plugins';
const views = pluginViews(Date.now());
const [delivery] = views;
if (!delivery) throw new Error('no examples');

const signedInAs = (role: Role): Me => ({
  ...ME,
  activeOrganizationSlug: 'acme',
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});

/** The pages, with the plugins of the demo behind them. */
function open(
  path: string,
  { role = 'admin', plugins = views }: { role?: Role; plugins?: PluginView[] } = {},
) {
  const server = answerSettings(new FakeServer(signedInAs(role)), { plugins });
  const demo = createDemoPlugins(Date.now());
  const answer = (method: string, ...rest: string[]) => {
    server.on(`${method} ${[API, ...rest].join('/')}`, ({ body }: RecordedCall) => {
      return demo.route(method, ['plugins', ...rest], body) ?? apiError(500, 'internal');
    });
  };
  answer('POST');
  answer('POST', 'look');
  answer('POST', 'read');
  server.on('POST /api/v1/orgs/acme/connector-address-checks', () => Response.json({ kind: 'sign_in' }));
  for (const plugin of plugins) {
    const { id } = plugin;
    if (views.includes(plugin)) answer('GET', id);
    else server.on(`GET ${API}/${id}`, () => Response.json(plugin));
    answer('PATCH', id);
    answer('DELETE', id);
    answer('GET', id, 'versions');
    answer('POST', id, 'look');
    answer('POST', id, 'refresh');
    server.on(`GET ${API}/${id}/file`, () =>
      Response.json({ path: 'hooks/start.sh', bytes: 9, text: 'echo hi', truncated: false }),
    );
  }
  return { server, ...renderApp(path.startsWith('/o/') ? path : `${PAGES}${path}`, server) };
}
const bodies = (calls: RecordedCall[]) => calls.map(({ body }) => body);

describe('the list of plugins', () => {
  it('says what each has, where it came from and who has it', async () => {
    const { container } = open('');
    const rows = within(await screen.findByRole('list', { name: 'Plugins' })).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(
        /delivery.*Shared.*On by default.*2 skills, 2 commands, 1 subagent, 2 hooks, 3 MCP/,
      ),
      expect.stringMatching(/notes.*Personal.*1 skill.*Uploaded/),
    ]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('is closed to viewers, and offers the first one where there is none', async () => {
    const { unmount } = open('', { role: 'viewer' });
    expect(await screen.findByText(/member role to use plugins/)).toBeInTheDocument();
    unmount();
    open('', { plugins: [] });
    expect(await screen.findByText('No plugin yet')).toBeInTheDocument();
  });
});

describe('a new plugin', () => {
  const upload = async () => {
    const page = open('/new');
    await page.user.click(await screen.findByRole('radio', { name: 'Upload' }));
    await page.user.upload(screen.getByLabelText('Choose a folder'), new File(['x'], 'a.md'));
    await screen.findByRole('radiogroup', { name: 'Plugins that were found' });
    return page;
  };

  it('is one of several, and is only added once somebody has seen what it runs', async () => {
    const { server, user, container } = await upload();
    expect(screen.getByRole('radio', { name: 'empty' })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'delivery' }));
    const form = within(await screen.findByRole('form', { name: 'Add delivery' }));
    const hooks = within(form.getByRole('list', { name: 'Hooks' })).getAllByRole('listitem');
    expect(hooks.map(({ textContent }) => textContent)).toEqual([
      expect.stringContaining('hooks/start.sh'),
      expect.stringContaining('note-failure.mjs'),
    ]);
    expect(form.getByRole('list', { name: 'MCP servers' })).toHaveTextContent('TICKETS_TOKEN');
    const harnesses = form.getByRole('list', { name: 'In each harness' });
    expect(harnesses).toHaveTextContent('Claude Code: everything above');
    expect(harnesses).toHaveTextContent('without hooks for PostToolUseFailure');
    const servers = form.getByRole('list', { name: 'MCP servers with an address' });
    await waitFor(() => {
      expect(servers).toHaveTextContent(/board.*Needs a sign-in/);
    });
    expect(servers).toHaveTextContent(/metrics.*Needs a credential, for X-Metrics-Key/);
    expect(
      form.getByText(/It brings 3 MCP servers\. Each of them adds the descriptions/),
    ).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);

    const add = form.getByRole('button', { name: 'Add plugin' });
    expect(add).toBeDisabled();
    await user.click(form.getByRole('checkbox', { name: /I have seen what it runs/ }));
    await user.click(add);
    await waitFor(() => {
      expect(bodies(server.callsTo(`POST ${API}`))).toEqual([
        {
          ...{ from: 'upload', name: 'delivery', scope: 'personal', onByDefault: false },
          ...{ path: 'plugins/delivery', acknowledge: 'a'.repeat(64) },
          upload: { files: [{ path: 'a.md', executable: false, content: btoa('x') }] },
        },
      ]);
    });
  });

  it('needs no such word when it runs nothing, and says when its name is taken', async () => {
    const { server, user } = await upload();
    server.on(`POST ${API}`, () => apiError(409, 'conflict', 'a plugin with this name already exists'));
    await user.click(screen.getByRole('radio', { name: 'notes' }));
    const form = within(await screen.findByRole('form', { name: 'Add notes' }));
    expect(form.queryByRole('checkbox')).toBeNull();
    await user.click(form.getByRole('button', { name: 'Add plugin' }));
    expect(await form.findByText(/already exists/)).toBeInTheDocument();
  });
});

describe('a server of a plugin with an address', () => {
  it('leads to its connector, or to a new one', async () => {
    const { container } = open(`/${PLUGIN_IDS.delivery}`);
    const servers = within(await screen.findByRole('list', { name: 'MCP servers with an address' }));
    expect(await servers.findByRole('link', { name: 'Open connector for board' })).toHaveAttribute(
      ...['href', `/o/acme/settings/connectors/${CONNECTOR_IDS.board}`],
    );
    expect(servers.getByRole('link', { name: 'Add connector for metrics' })).toHaveAttribute(
      'href',
      expect.stringContaining(`/connectors/new?plugin=${PLUGIN_IDS.delivery}&server=metrics`),
    );
    expect(await axeViolations(container)).toEqual([]);
  });

  it('keeps the plugin from being ready, which its page says first, with the way to solve it', async () => {
    const needing = {
      ...delivery,
      servers: delivery.servers.map((server) =>
        server.name === 'board'
          ? { ...server, state: 'needs_sign_in' as const, reason: 'it needs a sign-in to "Delivery board"' }
          : server,
      ),
    };
    open(`/${needing.id}`, { plugins: [needing] });
    const problems = within(await screen.findByRole('list', { name: 'What delivery still needs' }));
    expect(problems.getByRole('link', { name: 'Sign in to Delivery board' })).toHaveAttribute(
      ...['href', `/o/acme/settings/connectors/${CONNECTOR_IDS.board}`],
    );
    expect(problems.getByText(/it needs values for TICKETS_TOKEN/)).toBeInTheDocument();
  });

  it('is set up anew in the place of the connector that is there', async () => {
    const { server, user } = open(
      `/o/acme/settings/connectors/new?plugin=${PLUGIN_IDS.delivery}&server=board`,
    );
    const connectors = 'POST /api/v1/orgs/acme/connectors';
    server.on(connectors, () => apiError(500, 'internal', 'Not in this test.'));
    expect(await screen.findByText(/takes the place of Delivery board/)).toBeInTheDocument();
    for (let step = 0; step < 3; step++) {
      await user.click(await screen.findByRole('button', { name: 'Continue' }));
    }
    await user.click(screen.getByRole('button', { name: 'Create connector' }));
    await waitFor(() => {
      expect(bodies(server.callsTo(connectors))).toMatchObject([
        {
          ...{ name: 'delivery-board', url: 'https://board.example.test/mcp' },
          plugin: { id: PLUGIN_IDS.delivery, server: 'board', replace: true },
        },
      ]);
    });
  });

  it('is for administrators to connect when the plugin is shared, also of a project', async () => {
    const plugin = { ...delivery, scope: 'project' as const, projectId: PLUGIN_IDS.notes };
    const { unmount } = open(`/${plugin.id}`, { role: 'member', plugins: [plugin] });
    expect(await screen.findByText('An administrator can add a connector for it.')).toBeInTheDocument();
    unmount();
    open(`/${plugin.id}`, { plugins: [plugin] });
    expect(await screen.findByText(/one of the organization, not only of the project/)).toBeInTheDocument();
  });

  it('gets a connector whose address and place are not a choice', async () => {
    const { server, user, router, container } = open(`/${PLUGIN_IDS.delivery}`);
    const connectors = '/api/v1/orgs/acme/connectors';
    server.on(`POST ${connectors}`, () => apiError(500, 'internal', 'Not in this test.'));
    await user.click(await screen.findByRole('link', { name: 'Add connector for metrics' }));
    expect(router.state.location.pathname).toBe('/o/acme/settings/connectors/new');
    const next = async () => {
      await user.click(await screen.findByRole('button', { name: 'Continue' }));
    };
    expect(await screen.findByText(/Sessions with the plugin delivery have it/)).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Only me' })).toBeNull();
    await next();
    expect(screen.getByRole('textbox', { name: 'Address' })).toHaveAttribute('readonly');
    expect(await axeViolations(container)).toEqual([]);
    await next();
    expect(screen.getByRole('textbox', { name: 'Name of the header' })).toHaveValue('X-Metrics-Key');
    await next();
    await user.click(screen.getByRole('button', { name: 'Create connector' }));
    await waitFor(() => {
      expect(bodies(server.callsTo(`POST ${connectors}`))).toEqual([
        {
          ...{ name: 'delivery-metrics', displayName: 'delivery metrics', scope: 'organization' },
          ...{ transport: 'http', url: 'https://metrics.example.test/mcp', credentialMode: 'per_user' },
          ...{ auth: 'static_header', headerName: 'X-Metrics-Key' },
          plugin: { id: PLUGIN_IDS.delivery, server: 'metrics' },
        },
      ]);
    });
  });
});

describe('a plugin', () => {
  it('shows its files when somebody opens them', async () => {
    const { user, container } = open(`/${PLUGIN_IDS.delivery}`);
    await user.click(await screen.findByRole('button', { name: /Files that can be run/ }));
    await user.click(screen.getByRole('button', { name: 'hooks/start.sh' }));
    expect(await screen.findByText('echo hi')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('is only updated once somebody has seen what is different', async () => {
    const { server, user } = open(`/${PLUGIN_IDS.delivery}`);
    await user.click(await screen.findByRole('button', { name: 'Read the repository again' }));
    const newer = within(await screen.findByRole('region', { name: 'What is newer' }));
    expect(newer.getByRole('list', { name: 'Hooks' })).toHaveTextContent('added');
    expect(newer.getByRole('list', { name: 'Files that can be run' })).toHaveTextContent(
      'changedhooks/start.sh',
    );
    const use = newer.getByRole('button', { name: 'Use the newer one' });
    expect(use).toBeDisabled();
    await user.click(newer.getByRole('checkbox', { name: /I have seen what it runs/ }));
    await user.click(use);
    await waitFor(() => {
      expect(bodies(server.callsTo(`POST ${API}/${PLUGIN_IDS.delivery}/refresh`))).toEqual([
        { commit: '9d03ac51'.repeat(5), acknowledge: 'b'.repeat(64) },
      ]);
    });
    expect(await screen.findByText('Sessions now get version 3')).toBeInTheDocument();
  });

  it('can be disabled and deleted by whoever manages it', async () => {
    const { server, user } = open(`/${PLUGIN_IDS.delivery}`);
    await user.click(await screen.findByRole('button', { name: 'Disable' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Disable' }));
    await waitFor(() => {
      expect(bodies(server.callsTo(`PATCH ${API}/${PLUGIN_IDS.delivery}`))).toEqual([{ status: 'disabled' }]);
    });
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(server.callsTo(`DELETE ${API}/${PLUGIN_IDS.delivery}`)).toHaveLength(1);
    });
  });
});
