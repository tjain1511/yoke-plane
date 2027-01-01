import {
  type Role,
  type Session,
  SessionOutputs,
  type StoredSessionEvent,
  type WorkspaceQuery,
} from '@yoke/contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axeViolations, setWindowWidth } from '@yoke/ui/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { connectorDetails, listConnectors } from '../../demo/demo-connectors.ts';
import { listed, machine, ME, SESSION_IDS, sessions, TURN_ID } from '../../demo/demo-data.ts';
import { harnessModels } from '../../demo/demo-models.ts';
import { repositoryView, workRepository } from '../../demo/demo-repository.ts';
import { createDemoWorkspace } from '../../demo/demo-workspace.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { sessionPanel } from '../../testing/session-panel.ts';
import { CONNECTORS, MODELS } from '../../testing/settings-answers.ts';
import { snapshotOf } from '../../testing/snapshot.ts';
import { Markdown } from '../chat/markdown.tsx';
// Loaded before the first test, see `renderApp`.
import '../chat/session-page.tsx';
import './workspace-views.tsx';

const now = Date.now();
const example = sessions(now).find(({ id }) => id === SESSION_IDS.expiring);
if (!example) throw new Error('no example session');
const session: Session = { ...example, machine: machine(now), repository: workRepository() };
const path = `/api/v1/orgs/acme/sessions/${session.id}`;
const ASK = `POST ${path}/workspace/query`;

beforeEach(() => {
  localStorage.clear();
  setWindowWidth(1440);
});

const answer = (body: string): StoredSessionEvent => ({
  ...{ v: 1, type: 'message.completed', turnId: TURN_ID },
  message: {
    ...{ id: '00000000-0000-4000-8005-000000000001', seq: 1, turnId: TURN_ID, role: 'assistant', body },
    createdAt: new Date(now).toISOString(),
  },
});

/** The app with the files of the demo. */
async function open(
  search: string,
  {
    shown = session,
    role = 'member',
    says = null,
  }: { shown?: Session; role?: Role; says?: string | null } = {},
) {
  const workspace = createDemoWorkspace(now);
  const organizations = ME.organizations.map((organization) => ({ ...organization, role }));
  const server = new FakeServer({ ...ME, activeOrganizationSlug: 'acme', organizations })
    .on(`GET ${path}`, () => Response.json(shown))
    .on(`GET ${path}/connectors`, () => page([]))
    .on(`GET ${path}/access`, () => apiError(403, 'forbidden'))
    .on(`GET ${path}/usage`, () => apiError(500, 'internal'))
    .on(`GET ${path}/secret-bindings`, () => page([]))
    .on('GET /api/v1/orgs/acme/secret-bindings', () => page([]))
    .on(CONNECTORS, () => Response.json(listConnectors(connectorDetails(now))))
    .on(MODELS, () => page(harnessModels()))
    .on('GET /api/v1/orgs/acme/sessions', () => page([listed(shown)]))
    .on(`GET ${path}/repository`, () => Response.json(repositoryView(now)))
    .on(`POST ${path}/repository/pull-request/refresh`, () => Response.json(repositoryView(now)))
    .on(`GET ${path}/outputs`, () => workspace.route(shown, 'GET', ['outputs'], undefined))
    .on(ASK, ({ body }) => workspace.route(shown, 'POST', ['workspace', 'query'], body));
  const app = renderApp(`/o/acme/sessions/${shown.id}${search}`, server);
  await screen.findByRole('heading', { level: 1, name: shown.title, hidden: true });
  const stream = app.streams.at(-1);
  stream?.open();
  stream?.send(snapshotOf(says === null ? [] : [answer(says)], { session: shown }));
  return { ...app, server };
}
const panel = async () => within(await sessionPanel());
const asked = (server: FakeServer) => server.callsTo(ASK).map(({ body }) => body);

describe('the workspace', () => {
  it('opens beside the conversation, and its address leads to the same place', async () => {
    const { user, router } = await open('');
    await user.click(await screen.findByRole('button', { name: 'Session panel' }));
    await user.click(await screen.findByRole('tab', { name: 'Files' }));
    const workspace = await panel();
    await workspace.findByRole('tree', { name: 'Files of the workspace' });
    expect(router.state.location.search).toEqual({ view: 'files' });
    expect(screen.getByRole('log', { name: 'Conversation' })).toBeVisible();
    await user.click(workspace.getByRole('tab', { name: 'Overview' }));
    expect(await workspace.findByRole('list', { name: 'Artifacts' })).toBeVisible();
    expect(router.state.location.search).toMatchObject({ view: 'overview' });
    await user.click(workspace.getByRole('button', { name: 'Hide the panel' }));
    expect(screen.queryByRole('tabpanel')).toBeNull();
    expect(router.state.location.search).toEqual({});
  });

  it('is a sheet on a small screen', async () => {
    setWindowWidth(390);
    await open('?view=files');
    const sheet = await screen.findByRole('dialog', { name: 'Session panel' });
    expect(await within(sheet).findByRole('tree')).toBeInTheDocument();
  });

  it('opens as without an address when the address makes no sense', async () => {
    await open('?view=nothing&commit=x');
    expect(await screen.findByRole('log', { name: 'Conversation' })).toBeVisible();
    expect(screen.queryByRole('complementary', { name: 'Session panel' })).toBeNull();
  });

  it('says why there are no files, and leads to the artifacts', async () => {
    const paused = { ...session, machine: machine(now, { status: 'paused' }) };
    const { user, server } = await open('?view=files', { shown: paused });
    const workspace = await panel();
    expect(await workspace.findByText('The machine is paused')).toBeVisible();
    await user.click(workspace.getByRole('button', { name: 'Show the artifacts' }));
    expect(await workspace.findByText('Summary of the export')).toBeVisible();
    expect(workspace.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(asked(server)).toEqual([]);
  });

  it.each([
    ['paused', { ...session, machine: machine(now, { status: 'paused' }) }, 'The machine is paused'],
    ['gone', { ...session, machine: null }, 'There is no machine'],
  ])('keeps the branches and what was not pushed when the machine is %s', async (_name, shown, notice) => {
    const { server, container } = await open('?view=history', { shown });
    const workspace = await panel();
    expect(await workspace.findByText(notice)).toBeVisible();
    const unpushed = workspace.getByRole('list', { name: 'Commits not pushed' });
    expect(within(unpushed).getAllByRole('listitem')).toHaveLength(2);
    const branches = workspace.getByRole('list', { name: 'Branches' });
    expect(within(branches).getAllByRole('listitem')[0]).toHaveTextContent(
      /csv-exportOnly here2 commits ahead of main, 2 not pushed/,
    );
    expect(workspace.getByText(/^Branches and commits as of/)).toBeVisible();
    expect(asked(server)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('the files', () => {
  it('reads a folder when it is opened, with the keyboard alone', async () => {
    const { user, server } = await open('?view=files');
    const workspace = await panel();
    const web = await workspace.findByRole('treeitem', { name: /^web, modified, repository/ });
    const before = asked(server).length;
    web.focus();
    await user.keyboard('{ArrowRight}');
    expect(await workspace.findByRole('treeitem', { name: 'README.md, modified' })).toBeVisible();
    expect(asked(server)).toHaveLength(before + 1);
    expect(workspace.queryByText('node_modules')).toBeNull();
    await user.keyboard('{End}{Enter}');
    expect(await workspace.findByRole('region', { name: 'web/README.md' })).toBeVisible();
    await user.click(workspace.getByRole('button', { name: 'Show what git ignores' }));
    expect(await workspace.findByRole('treeitem', { name: 'node_modules, ignored by git' })).toBeVisible();
  });

  it('pages a large folder', async () => {
    const { user } = await open('?view=files&path=web/fixtures/case-001.json');
    const workspace = await panel();
    await user.click(await workspace.findByText('Show more (120 left)'));
    expect(await workspace.findByRole('treeitem', { name: 'case-620.json' })).toBeInTheDocument();
  });

  it('finds a file by its name and shows it', async () => {
    const { user } = await open('?view=files');
    const workspace = await panel();
    await user.type(await workspace.findByRole('searchbox', { name: 'Find a file' }), 'CSV.TS');
    const found = await workspace.findByRole('list', { name: 'Files found' });
    await user.click(await within(found).findByRole('button', { name: /csv\.ts/ }));
    const text = await workspace.findByRole('group', { name: 'Text of web/src/export/csv.ts' });
    expect(text).toHaveTextContent(/export function toCsv/);
    expect(workspace.getByRole('link', { name: 'Download' })).toHaveAttribute(
      'href',
      `${path}/workspace/file?path=web%2Fsrc%2Fexport%2Fcsv.ts&download=1`,
    );
    expect(await workspace.findByRole('button', { name: 'Write rows as CSV' })).toBeVisible();
  });

  it('puts the path of a file into the message', async () => {
    const { user } = await open('?view=files&path=web/README.md');
    const input = await screen.findByRole('textbox', { name: 'Message' });
    await user.type(input, 'Look at');
    const workspace = await panel();
    await user.click(await workspace.findByRole('button', { name: 'Mention in the message' }));
    expect(input).toHaveValue('Look at `web/README.md` ');
  });

  it('shows Markdown as a page or as it is written', async () => {
    const { user } = await open('?view=files&path=web/README.md');
    const workspace = await panel();
    const preview = await workspace.findByRole('group', { name: 'Preview of web/README.md' });
    expect(await within(preview).findByRole('table')).toBeVisible();
    await user.click(workspace.getByRole('button', { name: 'Source' }));
    expect(await workspace.findByRole('group', { name: 'Text of web/README.md' })).toHaveTextContent('# Web');
  });

  it('never shows what is too large or not for people', async () => {
    const { router } = await open('?view=files&path=web/data/rows.csv');
    const workspace = await panel();
    expect(await workspace.findByText(/^The first .* of 23 MB\./)).toBeVisible();
    await router.navigate({ to: '.', search: { view: 'files', path: 'web/data/archive.zip' } });
    expect(await workspace.findByText(/There is no preview for it/)).toBeVisible();
    await router.navigate({ to: '.', search: { view: 'files', path: 'web/gone.ts' } });
    expect(await workspace.findByText('There is nothing at this place any more.')).toBeVisible();
  });
});

describe('changes and history', () => {
  it('compares the files, the last commit and the base', async () => {
    const { user, server } = await open('?view=changes&range=head_to_files&path=src/export/report.ts');
    const workspace = await panel();
    const diff = await workspace.findByRole('group', { name: 'Changes of src/export/report.ts' });
    expect(diff).toHaveTextContent(/added:.*return toCsv\(sorted, COLUMNS\)/);
    expect(
      workspace.getByRole('button', { name: /^deleted src\/legacy\/dump\.sh 0 lines added/ }),
    ).toHaveAttribute('aria-expanded', 'false');
    await user.click(workspace.getByRole('button', { name: 'Before and after side by side' }));
    expect(within(diff).getAllByRole('row')[1]?.querySelectorAll('td')).toHaveLength(4);
    await user.click(workspace.getByRole('combobox', { name: 'What to compare' }));
    await user.click(await screen.findByRole('option', { name: 'Committed' }));
    expect(await workspace.findByText('2 files')).toBeVisible();
    expect(asked(server)).toContainEqual({
      kind: 'compare',
      repository: 'web',
      range: { kind: 'base_to_head' },
    });
  });

  it('lists the commits and opens one of them', async () => {
    const { user, router } = await open('?view=history');
    const workspace = await panel();
    const commits = await workspace.findByRole('list', { name: 'Commits' });
    expect(workspace.getByText('Only here')).toBeVisible();
    expect(workspace.getByText('2 commits ahead of main, 2 not pushed')).toBeVisible();
    expect(within(commits).getAllByRole('button')).toHaveLength(30);
    await user.click(workspace.getByRole('button', { name: 'Show older commits' }));
    await waitFor(() => {
      expect(within(commits).getAllByRole('button')).toHaveLength(60);
    });
    await user.click(within(commits).getByRole('button', { name: /^Write rows as CSV/ }));
    expect(await workspace.findByRole('heading', { name: 'Write rows as CSV' })).toBeVisible();
    // It was called something else before.
    expect(await workspace.findByText('Was src/main.ts')).toBeVisible();
    await user.click(workspace.getByRole('button', { name: 'Show the whole file src/index.ts' }));
    expect(router.state.location.search).toMatchObject({ view: 'files', path: 'web/src/index.ts' });
    expect(await workspace.findByText(/^As it was in/)).toBeVisible();
  });
});

describe('the artifacts', () => {
  it('are listed in Overview, a few at first, and one is shown and deleted there', async () => {
    const { user, server, router } = await open('?view=outputs');
    const workspace = await panel();
    const artifacts = await workspace.findByRole('list', { name: 'Artifacts' });
    expect(workspace.queryByRole('list', { name: 'Branches' })).toBeNull();
    expect(within(artifacts).getAllByRole('listitem')).toHaveLength(5);
    await user.click(workspace.getByRole('button', { name: 'Show all 10' }));
    expect(within(artifacts).getAllByRole('listitem')).toHaveLength(10);
    await user.click(workspace.getByRole('button', { name: /^New logo/ }));
    expect(router.state.location.search).toMatchObject({ view: 'outputs' });
    expect(workspace.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    await user.click(await workspace.findByRole('button', { name: 'Back to Overview' }));
    await user.click(await workspace.findByRole('button', { name: /^New logo/ }));
    const id = '00000000-0000-4000-8041-000000000003';
    expect(await workspace.findByRole('link', { name: 'Download' })).toHaveAttribute(
      'href',
      expect.stringContaining(`${path}/artifacts/${id}?download=1`),
    );
    server.on(`DELETE ${path}/artifacts/${id}`, () => Response.json(null));
    await user.click(workspace.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete this artifact?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await workspace.findByRole('list', { name: 'Artifacts' })).toBeVisible();
    expect(server.callsTo(`DELETE ${path}/artifacts/${id}`)).toHaveLength(1);
  });

  it('say of work on the base branch itself that it is not all pushed', async () => {
    const { router, server } = await open('');
    const outputs = SessionOutputs.parse(
      await createDemoWorkspace(now).route(session, 'GET', ['outputs'], undefined).json(),
    );
    const { directory = '', repositories = [] } = outputs.overview ?? {};
    const overview = {
      directory,
      repositories: repositories.map((one) => ({
        ...one,
        branch: 'main',
        branches: one.branches.slice(1).map((main) => ({ ...main, ahead: 1, unpushed: 1 })),
      })),
    };
    server
      .on(`GET ${path}/outputs`, () => Response.json({ ...outputs, overview }))
      .on(ASK, ({ body }) =>
        Response.json(
          (body as WorkspaceQuery).kind === 'overview'
            ? { kind: 'overview', ...overview }
            : (body as WorkspaceQuery).kind === 'log'
              ? { kind: 'log', commits: [], nextOffset: null }
              : { kind: 'compare', files: [], total: 0 },
        ),
      );
    await router.navigate({ to: '.', search: { view: 'history' } });
    const workspace = await panel();
    expect((await workspace.findByText('Partly pushed')).parentElement).toHaveTextContent(
      /^Partly pushed1 not pushed$/,
    );
    await router.navigate({ to: '.', search: { view: 'changes' } });
    expect(await workspace.findByText('main compared with the pushed main')).toBeVisible();
  });

  it('are what an administrator sees of a session of somebody else', async () => {
    const shown = { ...session, ownerUserId: '00000000-0000-4000-8001-000000000099' };
    const { user } = await open('?view=files', { shown, role: 'admin' });
    const workspace = await panel();
    expect(await workspace.findByText('Only the owner sees the files')).toBeVisible();
    await user.click(workspace.getByRole('button', { name: 'Show the artifacts' }));
    await user.click(await workspace.findByRole('button', { name: /^Example of a report/ }));
    expect(workspace.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('have no violations of accessibility rules in any view', async () => {
    const { router, container } = await open('?view=files&path=web/src/index.ts');
    const workspace = await panel();
    await workspace.findByRole('group', { name: 'Text of web/src/index.ts' });
    expect(await axeViolations(container)).toEqual([]);
    for (const [view, name] of [
      ['changes', 'Files that differ'],
      ['history', 'Commits'],
      ['outputs', 'Artifacts'],
    ] as const) {
      await router.navigate({ to: '.', search: { view } });
      await workspace.findByRole('list', { name });
      expect(await axeViolations(container)).toEqual([]);
    }
  });
});

describe('the previews', () => {
  const kept = (number: number) =>
    `?view=outputs&artifact=00000000-0000-4000-8041-${String(number).padStart(12, '0')}`;
  const contents: Record<string, string> = {
    '000000000002': 'date,name\n2026-01-01,"a, b"\n',
    '000000000004': '<!doctype html><title>x</title><h1>Hello</h1>',
    '000000000005': JSON.stringify({
      cells: [{ cell_type: 'code', source: 'one()', outputs: [{ output_type: 'stream', text: '9000' }] }],
    }),
    '000000000006': '\u001b[31mfailed\u001b[0m',
    '000000000007': 'report:\n  limit: 100\n',
  };
  beforeEach(() => {
    // The viewers read what the control plane keeps from an address.
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      const id = /(\d{12})\?/.exec(url as string)?.[1] ?? '';
      return Promise.resolve(new Response(contents[id] ?? 'nothing'));
    });
    return () => {
      fetched.mockRestore();
    };
  });
  const frameOf = async () => {
    const workspace = await panel();
    return workspace.findByTitle<HTMLIFrameElement>(/^Preview of/);
  };

  it('keep a page that an agent wrote in a frame without an origin', async () => {
    await open(kept(4));
    const frame = await frameOf();
    const allowed = frame.getAttribute('sandbox')?.split(' ');
    expect(allowed).toEqual(['allow-scripts', 'allow-forms', 'allow-popups', 'allow-downloads']);
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
    // The rules stand before anything of the page.
    expect(frame.srcdoc).toMatch(
      /^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none';/,
    );
    expect(frame.srcdoc).toContain('<h1>Hello</h1>');
  });

  it('take a page from its own address where there is one', async () => {
    const { server } = await open('');
    const outputs = SessionOutputs.parse(
      await createDemoWorkspace(now).route(session, 'GET', ['outputs'], undefined).json(),
    );
    const url = 'http://previews.ports.example.test/v/x/quoting.html';
    server
      .on(`GET ${path}/outputs`, () =>
        Response.json({ ...outputs, previews: { hasAddress: true, network: 'media' } }),
      )
      .on(`POST ${path}/previews`, () => Response.json({ url, expiresAt: new Date(now).toISOString() }));
    cleanup();
    const app = renderApp(`/o/acme/sessions/${session.id}${kept(4)}`, server);
    await screen.findByRole('heading', { level: 1, name: session.title, hidden: true });
    app.streams.at(-1)?.open();
    app.streams.at(-1)?.send(snapshotOf([], { session }));
    const frame = await frameOf();
    expect(frame).toHaveAttribute('src', url);
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect((await panel()).getByRole('link', { name: 'Open in a new tab' })).toHaveAttribute(
      'href',
      expect.stringContaining('/previews/open?artifactId='),
    );
  });

  it('copy for a page only after a click, and only for the page that is shown', async () => {
    await open(kept(4));
    const frame = await frameOf();
    const written = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const activation = { isActive: false };
    Object.defineProperty(navigator, 'userActivation', { value: activation, configurable: true });
    const say = (source: MessageEventSource | null, data: unknown) =>
      window.dispatchEvent(new MessageEvent('message', { source, data }));
    const asked = { yoke: 'copy', text: 'from the page' };
    say(frame.contentWindow, asked);
    activation.isActive = true;
    say(window, asked);
    say(null, asked);
    say(frame.contentWindow, { ...asked, more: 1 });
    say(frame.contentWindow, { yoke: 'open', text: 'x' });
    expect(written).not.toHaveBeenCalled();
    say(frame.contentWindow, asked);
    expect(written).toHaveBeenCalledExactlyOnceWith('from the page');
    written.mockRestore();
    Reflect.deleteProperty(navigator, 'userActivation');
  });

  it('show tables, notebooks, trees and logs, and their text', async () => {
    const { user, router } = await open(kept(2));
    const workspace = await panel();
    expect(await workspace.findByRole('cell', { name: 'a, b' })).toBeVisible();
    await user.click(workspace.getByRole('button', { name: 'Source' }));
    expect(await workspace.findByRole('group', { name: /^Text of/ })).toBeVisible();
    const show = (number: number) =>
      router.navigate({
        to: '.',
        search: { view: 'outputs', artifact: `00000000-0000-4000-8041-${String(number).padStart(12, '0')}` },
      });
    await show(5);
    expect(await workspace.findByRole('group', { name: 'Output' })).toHaveTextContent('9000');
    await show(6);
    expect(await workspace.findByText('failed')).toHaveClass('text-destructive');
    await show(7);
    expect(await workspace.findByRole('button', { name: /report/ })).toBeVisible();
  });

  it('play film and sound, and offer what they cannot show to be downloaded', async () => {
    const { router } = await open(kept(8));
    const workspace = await panel();
    const video = await workspace.findByLabelText('Preview of outputs/report.webm');
    expect(video).toHaveAttribute('controls');
    fireEvent.error(video);
    expect(await workspace.findByText(/This browser cannot play it/)).toBeVisible();
    await router.navigate({
      to: '.',
      search: { view: 'outputs', artifact: '00000000-0000-4000-8041-000000000010' },
    });
    expect(await workspace.findByText(/There is no preview for it/)).toBeVisible();
    expect(workspace.getByText(/^Text document · /)).toBeVisible();
    expect(workspace.getByRole('link', { name: 'Download it' })).toHaveAttribute('download', 'letter.docx');
  });

  it('take the whole screen, and give it back with the keyboard', async () => {
    const { user } = await open(kept(2));
    const workspace = await panel();
    const button = await workspace.findByRole('button', { name: 'Full screen' });
    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'outputs/report.csv' });
    expect(await within(dialog).findByRole('cell', { name: 'a, b' })).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'outputs/report.csv' })).toBeNull();
    });
    expect(button).toHaveFocus();
    // A table has no page of its own, so its tab is this one.
    expect(workspace.getByRole('link', { name: 'Open in a new tab' })).toHaveAttribute(
      'href',
      expect.stringMatching(/view=outputs&.*wide=true|wide=true.*view=outputs/),
    );
  });
});

it('reads again when a turn ends', async () => {
  const { server, streams } = await open('?view=outputs');
  const workspace = await panel();
  await workspace.findByRole('list', { name: 'Artifacts' });
  const count = () => server.callsTo(`GET ${path}/outputs`).length;
  const before = count();
  const artifact = (
    (await createDemoWorkspace(now).route(session, 'GET', ['outputs'], undefined).json()) as SessionOutputs
  ).artifacts[0];
  if (!artifact) throw new Error('no artifact');
  streams.at(-1)?.send({ v: 1, type: 'artifact.saved', turnId: null, artifact });
  await waitFor(() => {
    expect(count()).toBeGreaterThan(before);
  });
});

describe('a link to a file in a message', () => {
  const paused = { ...session, machine: machine(now, { status: 'paused' }) };
  // The viewer reads what the control plane keeps from an address.
  beforeEach(() => {
    const kept = () => Promise.resolve(new Response('# Summary\n\nThe report can be exported.\n'));
    const reading = vi.spyOn(globalThis, 'fetch').mockImplementation(kept);
    return () => {
      reading.mockRestore();
    };
  });
  const link = (name: string) => screen.findByRole('button', { name });
  const text = (name: string) => screen.findByRole('group', { name });

  it('opens an output beside the conversation, and leads nowhere else', async () => {
    const { user, router, server } = await open('', {
      says: 'Created [summary.md](/workspace/outputs/summary.md) with text.',
    });
    const button = await link('Open summary.md in the workspace');
    expect(within(screen.getByRole('log')).queryByRole('link')).toBeNull();
    const { pathname } = router.state.location;
    await user.click(button);
    expect(await text('Preview of outputs/summary.md')).toHaveTextContent('The report can be exported');
    expect(router.state.location.pathname).toBe(pathname);
    expect(router.state.location.search).toMatchObject({ view: 'outputs' });
    // The control plane has it, so the machine is not asked.
    expect(asked(server)).toEqual([]);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('opens a file at its line, with the keyboard, wherever the path begins', async () => {
    const { user, router } = await open('', {
      says: '[one](/workspace/web/src/export/csv.ts:12) [two](src/index.ts#L1) [three](file:///workspace/web/README.md)',
    });
    (await link('one: open csv.ts at line 12 in the workspace')).focus();
    await user.keyboard('{Enter}');
    const shown = await text('Text of web/src/export/csv.ts');
    expect(shown.querySelector('.bg-accent [data-number]')).toHaveAttribute('data-number', '12');
    await user.click(await link('two: open index.ts at line 1 in the workspace'));
    expect(await text('Text of web/src/index.ts')).toBeVisible();
    await user.click(await link('three: open README.md in the workspace'));
    expect(await text('Preview of web/README.md')).toBeVisible();
    expect(router.state.location.search).toEqual({ view: 'files', path: 'web/README.md' });
  });

  it('opens a folder in the tree', async () => {
    const { user } = await open('', { says: 'See [the export](web/src/export/).' });
    await user.click(await link('the export: open export in the workspace'));
    const workspace = await panel();
    expect(await workspace.findByRole('treeitem', { name: /^export/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(await workspace.findByRole('treeitem', { name: 'csv.ts' })).toBeVisible();
  });

  it.each([
    ['/etc/passwd', 'This file is not in the session’s workspace'],
    ['../../secret.md', 'This file is not in the session’s workspace'],
    ['web/gone.ts', 'This file no longer exists'],
  ])('says why %s does not open', async (target, reason) => {
    const { user, router } = await open('', { says: `[it](${target})` });
    await user.click(await screen.findByRole('button', { name: /^it: open/ }));
    expect(await screen.findByText(reason)).toBeVisible();
    expect(router.state.location.search).toEqual({});
  });

  it('opens a kept file without the machine, and says why another cannot be read', async () => {
    const { user, server } = await open('', {
      shown: paused,
      says: '[kept](/elsewhere/outputs/summary.md) [other](src/index.ts)',
    });
    await user.click(await link('kept: open summary.md in the workspace'));
    expect(await text('Preview of outputs/summary.md')).toBeVisible();
    await user.click(await link('other: open index.ts in the workspace'));
    expect(await screen.findByText('The machine is paused')).toBeVisible();
    expect(asked(server)).toEqual([]);
  });

  it('opens the sheet on a small screen', async () => {
    setWindowWidth(390);
    const { user } = await open('', { says: '[summary.md](outputs/summary.md)' });
    await user.click(await link('Open summary.md in the workspace'));
    const sheet = await screen.findByRole('dialog', { name: 'Session panel' });
    expect(await within(sheet).findByRole('group', { name: 'Preview of outputs/summary.md' })).toBeVisible();
  });

  it('is only text where there is no session', () => {
    render(<Markdown text="[a](docs/a.md) [b](/workspace/b.md) ![c](c.png)" />);
    expect(screen.getByText('a')).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('leaves the addresses of the web as they are', async () => {
    await open('', { says: '[web](https://example.test/a.ts:12) and <https://example.test/>' });
    for (const one of await within(screen.getByRole('log')).findAllByRole('link')) {
      expect(one).toHaveAttribute('target', '_blank');
      expect(one).toHaveAttribute('rel', 'noreferrer noopener');
    }
    expect(screen.getByRole('link', { name: 'web' })).toHaveAttribute('href', 'https://example.test/a.ts:12');
  });
});
