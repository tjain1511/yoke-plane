import {
  type GitHostView,
  type RepositoryAction,
  type RepositoryOperation,
  type RepositoryOutcome,
  type Role,
  type Session,
  SessionOutputs,
  type SessionRepositoryView,
} from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations, setWindowWidth } from '@yoke/ui/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { connectorDetails, listConnectors } from '../../demo/demo-connectors.ts';
import { listed, machine, ME, sessions } from '../../demo/demo-data.ts';
import { harnessModels } from '../../demo/demo-models.ts';
import { GIT_ACCOUNT_IDS, gitAccount, gitHost, gitRepositories } from '../../demo/demo-git.ts';
import {
  demoPullRequest,
  fileDiff,
  repositoryChanges,
  repositoryView,
  workRepository,
} from '../../demo/demo-repository.ts';
import { createDemoWorkspace } from '../../demo/demo-workspace.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { openRow, openTab } from '../../testing/session-panel.ts';
import { CONNECTORS, MODELS } from '../../testing/settings-answers.ts';
import { snapshotOf } from '../../testing/snapshot.ts';
// Loaded before the first test, see `renderApp`.
import '../chat/session-page.tsx';

const now = Date.now();
const [example] = sessions(now);
if (!example) throw new Error('no example session');
const session: Session = { ...example, machine: machine(now), repository: workRepository() };
const path = `/api/v1/orgs/acme/sessions/${session.id}`;
const OPERATIONS = `POST ${path}/repository/operations`;
const PULL_REQUEST = `POST ${path}/repository/pull-request`;
const REFRESH = `${PULL_REQUEST}/refresh`;
const ID = '0193f3a0-0000-7000-8000-00000000000a';
const OTHER = '0193f3a0-0000-7000-8000-00000000000b';

beforeEach(() => {
  setWindowWidth(1440);
});

async function openPanel({
  view = repositoryView(now),
  shown = session,
  role = 'member',
  hosts = [],
  compares = false,
  outcome = () => ({ ok: true, changes: view.changes, diff: null, commit: null, pushed: null }),
}: {
  view?: SessionRepositoryView;
  shown?: Session;
  role?: Role;
  hosts?: GitHostView[];
  /** Whether the machine can say what differs. Otherwise there is what the platform remembers. */
  compares?: boolean;
  outcome?: (action: RepositoryAction) => RepositoryOutcome;
} = {}) {
  let current = view;
  let asked: RepositoryAction | undefined;
  const operation = (done: RepositoryOutcome | null): RepositoryOperation => ({
    id: ID,
    repositoryId: null,
    action: asked ?? { kind: 'refresh' },
    outcome: done,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
  });
  const organizations = ME.organizations.map((organization) => ({ ...organization, role }));
  const workspace = createDemoWorkspace(now);
  const outputs = SessionOutputs.parse(await workspace.route(shown, 'GET', ['outputs'], undefined).json());
  const files = compares ? outputs.files : { ...outputs.files, available: false, reason: 'machine_too_old' };
  const server = new FakeServer({ ...ME, activeOrganizationSlug: 'acme', organizations })
    .on(`GET ${path}`, () => Response.json(shown))
    .on(`GET ${path}/connectors`, () => page([]))
    .on(`GET ${path}/access`, () => apiError(403, 'forbidden'))
    .on(`GET ${path}/usage`, () => apiError(500, 'internal'))
    .on(`GET ${path}/secret-bindings`, () => page([]))
    .on('GET /api/v1/orgs/acme/secret-bindings', () => page([]))
    .on(CONNECTORS, () => Response.json(listConnectors(connectorDetails(now))))
    .on('GET /api/v1/orgs/acme/git/hosts', () => page(hosts))
    .on(MODELS, () => page(harnessModels()))
    .on('GET /api/v1/orgs/acme/sessions', () => page([listed(shown)]))
    .on(`GET ${path}/outputs`, () => Response.json({ ...outputs, files }))
    .on(`POST ${path}/workspace/query`, ({ body }) =>
      workspace.route(shown, 'POST', ['workspace', 'query'], body),
    )
    .on(`GET ${path}/repository`, () => Response.json(current))
    .on(REFRESH, () => Response.json(current))
    .on(OPERATIONS, ({ body }) => {
      asked = body as RepositoryAction;
      return Response.json(operation(null), { status: 202 });
    })
    .on(`GET ${path}/repository/operations/${ID}`, () =>
      Response.json(operation(outcome(asked ?? { kind: 'refresh' }))),
    );
  const app = renderApp(`/o/acme/sessions/${shown.id}`, server);
  await screen.findByRole('heading', { level: 1, name: shown.title });
  const stream = app.streams.at(-1);
  stream?.open();
  stream?.send(snapshotOf([], { session: shown }));
  const section = await openTab('Changes');
  return {
    ...app,
    server,
    section,
    panel: within(section),
    change: (next: SessionRepositoryView) => {
      current = next;
    },
  };
}
const button = (name: string | RegExp) => screen.findByRole('button', { name });

describe('the changes of a session', () => {
  it('lists them with what is not committed and not pushed yet', async () => {
    const { panel, section } = await openPanel();
    expect(
      await panel.findByText('3 files not committed, 1 commit ahead of main, 1 not pushed.'),
    ).toBeVisible();
    const files = within(panel.getByRole('list', { name: 'Changed files' })).getAllByRole('listitem');
    expect(files).toHaveLength(4);
    expect(files[1]).toHaveTextContent(/added src\/export\/csv\.ts/);
    expect(panel.getByRole('button', { name: 'Commit' })).toBeEnabled();
    expect(panel.getByRole('button', { name: 'Push' })).toBeEnabled();
    // Nothing is at the host, so there is nothing to open one from.
    expect(panel.queryByRole('button', { name: /^Open/ })).toBeNull();
    expect(await axeViolations(section)).toEqual([]);
  });

  it('shows the changes of a file, asked from the machine', async () => {
    const { user, server } = await openPanel({
      outcome: () => ({
        ok: true,
        changes: null,
        diff: fileDiff('src/export/report.ts'),
        commit: null,
        pushed: null,
      }),
    });
    await user.click(await button(/report\.ts/));
    const sheet = await screen.findByRole('dialog', { name: 'src/export/report.ts' });
    expect(within(sheet).getByRole('status')).toHaveTextContent('Asking the machine');
    const diff = await within(sheet).findByRole('group', { name: 'Changes of src/export/report.ts' });
    expect(diff).toHaveTextContent('return toCsv(sorted);');
    expect(diff).not.toHaveTextContent('diff --git');
    expect(server.callsTo(OPERATIONS).map(({ body }) => body)).toEqual([
      { kind: 'diff', path: 'src/export/report.ts' },
    ]);
    expect(await axeViolations(sheet)).toEqual([]);
  });

  it('commits with a message that starts as the title of the session', async () => {
    let refuses = true;
    const { user, server } = await openPanel({
      outcome: () =>
        refuses
          ? { ok: false, problem: 'hook_refused', error: 'lint: 3 problems' }
          : { ok: true, changes: repositoryChanges(), diff: null, commit: null, pushed: null },
    });
    await user.click(await button('Commit'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Commit all changes' }));
    const message = dialog.getByLabelText('Message');
    expect(message).toHaveValue('Prototype the export to CSV');
    await user.clear(message);
    await user.click(dialog.getByRole('button', { name: 'Commit' }));
    expect(dialog.getByText('Enter a message of up to 5,000 characters.')).toBeInTheDocument();
    await user.type(message, 'Export rows');
    await user.click(dialog.getByRole('button', { name: 'Commit' }));
    // What the hook said is what helps.
    expect(await dialog.findByText('lint: 3 problems')).toBeInTheDocument();
    refuses = false;
    await user.click(dialog.getByRole('button', { name: 'Commit' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const calls = server.callsTo(OPERATIONS);
    expect(calls.map(({ body }) => body)).toEqual([
      { kind: 'commit', message: 'Export rows' },
      { kind: 'commit', message: 'Export rows' },
    ]);
    // The second one is another request.
    expect(new Set(calls.map(({ headers }) => headers.get('Idempotency-Key'))).size).toBe(2);
  });

  it('pushes, reads the changes again, and says why it did not work', async () => {
    const pushed = repositoryView(now, {
      changes: repositoryChanges({
        published: true,
        counts: { files: 1, additions: 1, deletions: 0, uncommitted: 0, ahead: 1, behind: 0, unpushed: 0 },
      }),
    });
    let works = false;
    const { user, panel, change } = await openPanel({
      outcome: () =>
        works
          ? { ok: true, changes: pushed.changes, diff: null, commit: null, pushed: 1 }
          : { ok: false, problem: 'push_rejected', error: 'x' },
    });
    await user.click(await button('Push'));
    expect(await panel.findByText(/Ask the agent to pull first/)).toBeInTheDocument();
    works = true;
    change(pushed);
    await user.click(await button('Push'));
    expect(await panel.findByText('1 commit ahead of main, all pushed.')).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Push' })).toBeNull();
    expect(panel.getByRole('button', { name: 'Open pull request' })).toBeEnabled();
  });

  it('opens a pull request with a text that can be changed, in the words of the host', async () => {
    const changes = repositoryChanges({ published: true });
    const view = repositoryView(now, { changes, pullRequestName: 'merge request' });
    const { user, server, panel } = await openPanel({ view });
    let refuses = true;
    const opened = {
      ...view,
      repository: workRepository({ pullRequest: demoPullRequest(now, { checks: 'failing' }) }),
    };
    server.on(PULL_REQUEST, () =>
      refuses
        ? Response.json(
            {
              error: { code: 'git_host_failed', message: 'no', details: { reason: 'pull_request_refused' } },
            },
            { status: 422 },
          )
        : Response.json(opened),
    );
    await user.click(await button('Open merge request'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Open a merge request' }));
    const title = dialog.getByLabelText(/^Title/);
    expect(title).toHaveValue('Prototype the export to CSV');
    expect(dialog.getByRole('checkbox', { name: /^Draft/ })).toBeChecked();
    await user.clear(title);
    await user.type(title, 'Export');
    await user.click(dialog.getByRole('checkbox', { name: /^Draft/ }));
    await user.click(dialog.getByRole('button', { name: 'Open merge request' }));
    expect(await dialog.findByText('The git host did not open it')).toBeInTheDocument();
    refuses = false;
    await user.click(dialog.getByRole('button', { name: 'Open merge request' }));
    expect(await panel.findByRole('link', { name: /^#128 Draft/ })).toHaveAttribute(
      'href',
      'https://github.com/acme/web/pull/128',
    );
    expect(server.callsTo(PULL_REQUEST).at(-1)?.body).toMatchObject({ title: 'Export', draft: false });
    expect(panel.queryByRole('button', { name: /^Open/ })).toBeNull();
  });

  it('asks how the pull request stands when the page opens', async () => {
    const repository = workRepository({ pullRequest: demoPullRequest(now) });
    const { server } = await openPanel({
      shown: { ...session, repository },
      view: repositoryView(now, { repository }),
    });
    await waitFor(() => {
      expect(server.callsTo(REFRESH)).toHaveLength(1);
    });
  });

  it('offers nothing to others, and says why it has to wait', async () => {
    const reader = await openPanel({ role: 'viewer' });
    expect(await reader.panel.findByText(/3 files not committed/)).toBeInTheDocument();
    expect(reader.panel.queryByRole('button', { name: /^(Commit|Push|Open|Look)/ })).toBeNull();
    reader.unmount();

    const paused = await openPanel({ shown: { ...session, machine: machine(now, { status: 'paused' }) } });
    expect(await paused.panel.findByRole('button', { name: 'Commit' })).toBeDisabled();
    expect(paused.panel.getByText('Available when the machine runs')).toBeInTheDocument();
    // Why is said once, above.
    expect(paused.panel.getAllByRole('status')).toHaveLength(1);
  });

  it('says why a session without a git account cannot push, and still commits', async () => {
    const repository = workRepository({ accountId: null });
    const { panel } = await openPanel({
      shown: { ...session, repository },
      view: repositoryView(now, { repository }),
    });
    expect(await panel.findByRole('button', { name: 'Push' })).toBeDisabled();
    expect(panel.getByText(/^Pushing needs a git account, and this session has none\./)).toBeVisible();
    expect(panel.getByRole('button', { name: 'Commit' })).toBeEnabled();
  });

  it('has a part for each of several repositories, and acts on the one of the button', async () => {
    const web = workRepository({ id: ID, directory: 'web' });
    const api = workRepository({ id: OTHER, fullName: 'acme/api', directory: 'api' });
    const shown = { ...session, repository: web, repositories: [web, api] };
    const { panel, user, server, section } = await openPanel({ shown });
    const part = within(await panel.findByRole('region', { name: 'acme/api' }));
    expect(panel.getByRole('region', { name: 'acme/web' })).toBeInTheDocument();
    await user.click(await part.findByRole('button', { name: 'Push' }));
    await waitFor(() => {
      expect(server.callsTo(OPERATIONS)).toHaveLength(1);
    });
    expect(server.callsTo(OPERATIONS)[0]?.query.get('repositoryId')).toBe(OTHER);
    expect(await axeViolations(section)).toEqual([]);
    expect(await openRow('Details')).toHaveTextContent('Git reachesThese repositories only');
    const list = within(await screen.findByRole('list', { name: 'Repositories' }));
    expect(list.getByRole('link', { name: 'acme/api' })).toBeInTheDocument();
  });

  it('are compared by the machine when it can be asked, below what there is to do', async () => {
    const { user, panel, section, router } = await openPanel({
      compares: true,
      shown: { ...session, repository: workRepository({ directory: 'web' }) },
    });
    expect(await panel.findByRole('list', { name: 'Files that differ' })).toBeVisible();
    expect(await panel.findByRole('button', { name: 'Commit' })).toBeEnabled();
    // One list of files is enough.
    expect(panel.queryByRole('list', { name: 'Changed files' })).toBeNull();
    expect(await axeViolations(section)).toEqual([]);
    await openTab('Overview');
    await user.click(await button('Changes of acme/web: 3 not committed · 1 not pushed'));
    expect(router.state.location.search).toMatchObject({ view: 'changes' });
  });

  it('has nothing to do on the base branch', async () => {
    const changes = repositoryChanges({ branch: 'main' });
    const { panel } = await openPanel({ view: repositoryView(now, { changes }) });
    await panel.findByText(/3 files not committed/);
    expect(panel.queryByRole('button', { name: 'Commit' })).toBeNull();
    expect(panel.queryByRole('button', { name: 'Push' })).toBeNull();
  });
});

it('shows the pull request in the list of sessions', async () => {
  const merged = demoPullRequest(now, { state: 'merged' });
  const server = new FakeServer()
    .on('GET /api/v1/orgs/acme/sessions', () =>
      page([
        listed({ ...session, repository: workRepository({ pullRequest: merged }) }),
        listed({ ...session, id: ID, title: 'Without one' }),
      ]),
    )
    .on('GET /api/v1/orgs/acme/projects', () => page([]));
  renderApp('/o/acme/sessions', server);
  const list = within(await screen.findByRole('list', { name: 'Sessions' }));
  expect(list.getByText('#128 Merged')).toBeInTheDocument();
  expect(list.getAllByText(/^#/)).toHaveLength(1);
});

describe('the repositories of a session', () => {
  const web = workRepository({ id: ID, directory: 'web' });
  const failed = workRepository({
    ...{ id: OTHER, fullName: 'acme/api', status: 'failed', problem: 'unreachable', branch: null },
  });
  const shown = { ...session, repository: web, repositories: [web, failed] };
  const REPOSITORIES = `${path}/repositories`;
  const section = async () => {
    await openTab('Overview');
    return within(await screen.findByRole('region', { name: 'Repositories' }));
  };

  it('can be tried again after a failure', async () => {
    const { user, server } = await openPanel({ shown });
    const list = await section();
    expect(list.getByText(/^It could not be cloned\. The git host did not answer\./)).toBeInTheDocument();
    await user.click(list.getByRole('button', { name: 'Clone again' }));
    await waitFor(() => {
      expect(server.callsTo(OPERATIONS)[0]?.body).toEqual({ kind: 'clone' });
    });
    expect(server.callsTo(OPERATIONS)[0]?.query.get('repositoryId')).toBe(OTHER);
  });

  it('can be removed, with or without their files', async () => {
    const { user, server } = await openPanel({ shown });
    server.on(`DELETE ${REPOSITORIES}/${ID}`, () => Response.json({ operation: null }));
    await user.click((await section()).getByRole('button', { name: 'More for acme/web' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove from this session…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Remove acme/web?' });
    expect(await axeViolations(dialog)).toEqual([]);
    await user.click(within(dialog).getByRole('checkbox', { name: /^Delete its files/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(server.callsTo(`DELETE ${REPOSITORIES}/${ID}`)[0]?.query.get('files')).toBe('delete');
  });

  it('offers the first repository in the same section and returns focus there', async () => {
    const { user } = await openPanel({
      shown: { ...session, repository: null, repositories: [] },
      hosts: [gitHost()],
    });
    const list = await section();
    const add = await list.findByRole('button', { name: 'Add repository' });
    await user.click(add);
    await screen.findByRole('dialog', { name: 'Add a repository' });
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(add).toHaveFocus();
    });
  });

  it('does not offer to add repositories to a viewer', async () => {
    await openPanel({ shown, hosts: [gitHost()], role: 'viewer' });
    expect((await section()).queryByRole('button', { name: 'Add repository' })).toBeNull();
  });

  it('get another one from the panel, next to the composer’s own button', async () => {
    const { user, server } = await openPanel({ shown, hosts: [gitHost()] });
    const accountId = GIT_ACCOUNT_IDS.app;
    let answer = () => apiError(409, 'session_closed', 'the session is archived');
    server
      .on('GET /api/v1/orgs/acme/git/accounts', () => page([gitAccount(now)]))
      .on(`GET /api/v1/orgs/acme/git/accounts/${accountId}/repositories`, () =>
        Response.json({ items: gitRepositories(now), nextCursor: null, truncated: false }),
      )
      .on(`GET /api/v1/orgs/acme/git/accounts/${accountId}/branches`, () => page([]))
      .on(`POST ${REPOSITORIES}`, () => answer());
    expect(await button('Add repository')).toBeVisible();
    const add = await (await section()).findByRole('button', { name: 'Add repository' });
    await user.click(add);
    const picker = within(await screen.findByRole('dialog', { name: 'Add a repository' }));
    expect(await picker.findByRole('option', { name: 'acme/web Is there already' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.click(picker.getByRole('option', { name: /^octo-example\/notes/ }));
    await user.click(picker.getByRole('button', { name: 'Add' }));
    expect(await picker.findByRole('alert')).toHaveTextContent('That did not work');
    answer = () => Response.json({ ...web, id: undefined, fullName: 'octo-example/notes' }, { status: 201 });
    await user.click(picker.getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(server.callsTo(`POST ${REPOSITORIES}`)[1]?.body).toEqual({
      ...{ host: 'github', fullName: 'octo-example/notes', accountId },
    });
  });
});
