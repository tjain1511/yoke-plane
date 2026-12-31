import type { Me, PluginView, Role } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { ME } from '../../demo/demo-data.ts';
import { createDemoPlugins, PLUGIN_IDS, pluginViews } from '../../demo/demo-plugins.ts';
import { apiError, FakeServer, type RecordedCall } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { answerSettings } from '../../testing/settings-answers.ts';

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
  for (const { id } of plugins) {
    answer('GET', id);
    answer('PATCH', id);
    answer('DELETE', id);
    answer('GET', id, 'versions');
    answer('POST', id, 'look');
    answer('POST', id, 'refresh');
    server.on(`GET ${API}/${id}/file`, () =>
      Response.json({ path: 'hooks/start.sh', bytes: 9, text: 'echo hi', truncated: false }),
    );
  }
  return { server, ...renderApp(`${PAGES}${path}`, server) };
}
const bodies = (calls: RecordedCall[]) => calls.map(({ body }) => body);

describe('the list of plugins', () => {
  it('says what each has, where it came from and who has it', async () => {
    const { container } = open('');
    const rows = within(await screen.findByRole('list', { name: 'Plugins' })).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(
        /delivery.*On by default.*Shared.*2 skills, 2 commands, 1 subagent, 2 hooks, 1 MCP/,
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
