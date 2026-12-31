import type { SessionListItem } from '@yoke/contracts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axeViolations, setWindowWidth } from '@yoke/ui/testing';
import { describe, expect, it, vi } from 'vitest';
import { listed, machine, ME, projects, sessions } from '../../../demo/demo-data.ts';
import { apiError, deferred, FakeServer, page } from '../../../testing/fake-server.ts';
import { renderApp } from '../../../testing/render-app.tsx';

const LIST = 'GET /api/v1/orgs/acme/sessions';
const PINNED = `${LIST}?pinned=only`;
const OTHERS = `${LIST}?pinned=without`;
const PROJECTS = 'GET /api/v1/orgs/acme/projects';

const HOUR = 3_600_000;
const [example] = sessions(Date.now()).map(listed);
if (!example) throw new Error('no example session');
const item = (number: number, change: Partial<SessionListItem> = {}): SessionListItem => ({
  ...example,
  id: `00000000-0000-4000-8099-${String(number).padStart(12, '0')}`,
  title: `Session ${String(number)}`,
  machine: null,
  state: 'idle',
  lastActivityAt: new Date().toISOString(),
  ...change,
});
const waiting = item(1, { title: 'Waiting', state: 'awaiting_approval' });
const busy = item(2, { title: 'Busy', state: 'working', machine: machine(Date.now(), { working: true }) });
const answered = item(3, { title: 'Answered', unread: true });
const old = item(4, { title: 'Old', lastActivityAt: new Date(Date.now() - 900 * HOUR).toISOString() });
const kept = item(5, { title: 'Kept', pinned: true });

const serverWith = (others: SessionListItem[], pinned: SessionListItem[] = []) =>
  new FakeServer()
    .on(LIST, () => page([]))
    .on(PINNED, () => page(pinned))
    .on(OTHERS, () => page(others));
const open = (server: FakeServer) => renderApp('/o/acme/sessions', server);
const sidebar = async () => within(await screen.findByRole('navigation', { name: 'Main' }));
const titlesOf = (list: HTMLElement) =>
  within(list)
    .getAllByRole('link')
    .map(({ textContent }) => textContent);
const session = async (title: string) => (await sidebar()).findByRole('link', { name: title });
const actions = async (title: string) =>
  (await sidebar()).findByRole('button', { name: `More options for ${title}` });

describe('the sessions', () => {
  it('are the own open ones: pinned first, then by day, each with one mark', async () => {
    const server = serverWith([waiting, busy, answered, old], [kept]);
    const { container } = open(server);
    const nav = await sidebar();
    expect(titlesOf(await nav.findByRole('list', { name: 'Pinned' }))).toEqual(['Kept']);
    expect(titlesOf(nav.getByRole('list', { name: 'Today' }))).toEqual(['Waiting', 'Busy', 'Answered']);
    expect(titlesOf(nav.getByRole('list', { name: 'Older' }))).toEqual(['Old']);
    expect(nav.queryByRole('list', { name: 'Yesterday' })).toBeNull();

    const link = (name: string) => nav.getByRole('link', { name });
    expect(link('Waiting')).toHaveAccessibleDescription('Waits for approval · no machine');
    expect(link('Busy')).toHaveAccessibleDescription('Machine running · agent is working');
    expect(link('Answered')).toHaveAccessibleDescription('New answer · No machine');
    // The tooltip, for a title that does not fit and for the mark.
    expect(link('Old')).toHaveAttribute('title', 'Old\nNo machine');
    const marks = [...container.querySelectorAll('nav[aria-label=Main] .glyph')];
    expect(marks.map((mark) => mark.getAttribute('data-state'))).toEqual([
      ...['off', 'asking', 'busy', 'off', 'off'],
    ]);
    expect(container.querySelectorAll('nav[aria-label=Main] [data-unread]')).toHaveLength(1);
    expect(server.callsTo(PINNED)[0]?.query.get('owner')).toBe('me');
    expect(server.callsTo(OTHERS)[0]?.query.get('status')).toBe('open');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('keep their place while they load, and say so when there are none', async () => {
    const answer = deferred<Response>();
    open(serverWith([]).on(OTHERS, () => answer.promise));
    expect(await screen.findByText('Loading your sessions')).toBeInTheDocument();
    answer.resolve(page([]));
    expect(await screen.findByText('Your chats will show here.')).toBeInTheDocument();
    expect(screen.queryByText('Loading your sessions')).toBeNull();
  });

  it('load page by page, and say when a page fails', async () => {
    let failures = 1;
    const server = serverWith([]).on(OTHERS, ({ query }) => {
      if (!query.has('cursor')) return page([item(10)], 'next');
      failures -= 1;
      return failures === 0 ? apiError(500, 'internal') : page([item(11)]);
    });
    const { user } = open(server);
    const problem = await screen.findByText('More sessions could not be loaded.');
    expect(await session('Session 10')).toBeInTheDocument();
    await user.click(within(problem).getByRole('button', { name: 'Try again' }));
    expect(await session('Session 11')).toBeInTheDocument();
    expect(server.callsTo(OTHERS).at(-1)?.query.get('cursor')).toBe('next');
  });

  it('can be tried again when they fail', async () => {
    let attempts = 0;
    const server = serverWith([]).on(OTHERS, () => {
      attempts += 1;
      return attempts === 1 ? apiError(500, 'internal') : page([busy]);
    });
    const { user } = open(server);
    const problem = await screen.findByText('Your sessions could not be loaded.');
    await user.click(within(problem).getByRole('button', { name: 'Try again' }));
    expect(await session('Busy')).toBeInTheDocument();
  });

  it('group by project when the person wants that, also the next time', async () => {
    const [website, platform] = projects(0);
    const server = serverWith([busy, { ...old, projectId: platform?.id ?? '' }], [kept]).on(PROJECTS, () =>
      page([website, platform]),
    );
    const { user, unmount } = open(server);
    await user.click(await (await sidebar()).findByRole('button', { name: 'Group sessions' }));
    expect(screen.getByRole('menuitemradio', { name: 'Day' })).toBeChecked();
    await user.click(screen.getByRole('menuitemradio', { name: 'Project' }));
    expect(titlesOf(await (await sidebar()).findByRole('list', { name: 'Platform' }))).toEqual(['Old']);
    expect(titlesOf((await sidebar()).getByRole('list', { name: 'Pinned' }))).toEqual(['Kept']);
    unmount();
    open(server);
    expect(titlesOf(await (await sidebar()).findByRole('list', { name: 'Website' }))).toEqual(['Busy']);
  });

  it('are one stop for Tab, and the arrow keys move between them', async () => {
    const { user } = open(serverWith([waiting, busy, old], [kept]));
    const first = await session('Kept');
    act(() => {
      first.focus();
    });
    await user.keyboard('{ArrowDown}');
    expect(await session('Waiting')).toHaveFocus();
    await user.keyboard('{End}');
    expect(await session('Old')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(await session('Old')).toHaveFocus();
    await user.keyboard('{Home}{ArrowUp}');
    expect(first).toHaveFocus();
    // Its menu, and then what comes after the list.
    await user.tab();
    expect(await actions('Kept')).toHaveFocus();
    await user.tab();
    expect((await sidebar()).getByRole('link', { name: 'All sessions' })).toHaveFocus();
  });
});

it('names the open session alone as the current page', async () => {
  const { user } = open(serverWith([busy, old]));
  await user.click(await session('Busy'));
  await waitFor(async () => {
    const links = (await sidebar()).getAllByRole('link', { current: 'page' });
    expect(links.map(({ textContent }) => textContent)).toEqual(['Busy']);
  });
});

describe('the menu of a session', () => {
  it('pins and unpins, and asks for the lists again', async () => {
    let pinned = false;
    const server = serverWith([])
      .on(PINNED, () => page(pinned ? [{ ...busy, pinned }] : []))
      .on(OTHERS, () => page(pinned ? [old] : [busy, old]))
      .on(`PUT /api/v1/orgs/acme/sessions/${busy.id}/pin`, () => {
        pinned = true;
        return new Response(null, { status: 204 });
      })
      .on(`DELETE /api/v1/orgs/acme/sessions/${busy.id}/pin`, () => apiError(500, 'internal', 'Not now.'));
    const { user } = open(server);
    await user.click(await actions('Busy'));
    expect(await axeViolations(screen.getByRole('menu'))).toEqual([]);
    await user.click(screen.getByRole('menuitem', { name: 'Pin' }));
    expect(titlesOf(await (await sidebar()).findByRole('list', { name: 'Pinned' }))).toEqual(['Busy']);
    await user.click(await actions('Busy'));
    await user.click(screen.getByRole('menuitem', { name: 'Unpin' }));
    expect(await screen.findByText('The session is still pinned')).toBeInTheDocument();
  });

  it('renames', async () => {
    const server = serverWith([busy]).on(`PATCH /api/v1/orgs/acme/sessions/${busy.id}`, () =>
      Response.json({ ...busy, title: 'Better' }),
    );
    const { user } = open(server);
    await user.click(await actions('Busy'));
    await user.click(screen.getByRole('menuitem', { name: 'Rename…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename session' });
    expect(await axeViolations(dialog)).toEqual([]);
    const title = within(dialog).getByRole('textbox', { name: 'Title' });
    await user.clear(title);
    await user.type(title, 'Better{Enter}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(server.callsTo(`PATCH /api/v1/orgs/acme/sessions/${busy.id}`)[0]?.body).toEqual({
        title: 'Better',
      });
    });
    expect(await session('Busy')).toHaveFocus();
  });

  it('archives after a question, and leaves the focus in the list', async () => {
    let archived = false;
    const change = `PATCH /api/v1/orgs/acme/sessions/${busy.id}`;
    const server = serverWith([])
      .on(OTHERS, () => page(archived ? [old] : [busy, old]))
      .on(change, () => {
        archived = true;
        return Response.json({ ...busy, status: 'archived' });
      });
    const { user } = open(server);
    await user.click(await actions('Busy'));
    await user.click(screen.getByRole('menuitem', { name: 'Archive…' }));
    await user.click(await screen.findByRole('button', { name: 'Keep it' }));
    expect(server.callsTo(change)).toEqual([]);
    expect(await session('Busy')).toHaveFocus();
    await user.click(await actions('Busy'));
    await user.click(screen.getByRole('menuitem', { name: 'Archive…' }));
    const question = await screen.findByRole('alertdialog', { name: 'Archive this session?' });
    await user.click(within(question).getByRole('button', { name: 'Archive' }));
    await waitFor(async () => {
      expect(await session('Old')).toHaveFocus();
    });
    await waitFor(() => {
      expect(server.callsTo(change)[0]?.body).toEqual({ status: 'archived' });
    });
    await waitFor(async () => {
      expect((await sidebar()).queryByRole('link', { name: 'Busy' })).toBeNull();
    });
  });

  it('shows another title at once, and the old one again when the server refuses it', async () => {
    const answer = deferred<Response>();
    const change = `PATCH /api/v1/orgs/acme/sessions/${busy.id}`;
    const { user } = open(serverWith([busy, old]).on(change, () => answer.promise));
    await user.click(await actions('Busy'));
    await user.click(screen.getByRole('menuitem', { name: 'Rename…' }));
    await user.clear(await screen.findByRole('textbox', { name: 'Title' }));
    await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Better{Enter}');
    expect(await session('Better')).toHaveFocus();
    answer.resolve(apiError(500, 'internal', 'Not now.'));
    expect(await screen.findByText('The session was not renamed')).toBeInTheDocument();
    expect(await session('Busy')).toBeInTheDocument();
  });

  it('moves a pinned one at once, and back when the server refuses it', async () => {
    const answer = deferred<Response>();
    const pin = `PUT /api/v1/orgs/acme/sessions/${busy.id}/pin`;
    const { user } = open(serverWith([busy, old], [kept]).on(pin, () => answer.promise));
    await user.click(await actions('Busy'));
    await user.click(screen.getByRole('menuitem', { name: 'Pin' }));
    const list = async (name: string) => titlesOf(await (await sidebar()).findByRole('list', { name }));
    await waitFor(async () => {
      expect((await list('Pinned')).sort()).toEqual(['Busy', 'Kept']);
    });
    expect((await sidebar()).queryByRole('list', { name: 'Today' })).toBeNull();
    answer.resolve(apiError(500, 'internal', 'Not now.'));
    expect(await screen.findByText('The session was not pinned')).toBeInTheDocument();
    expect(await list('Today')).toEqual(['Busy']);
    expect(await list('Pinned')).toEqual(['Kept']);
  });

  it('takes an archived one away at once, and brings it back with Undo', async () => {
    const change = `PATCH /api/v1/orgs/acme/sessions/${busy.id}`;
    const first = deferred<Response>();
    let isArchived = false;
    const server = serverWith([])
      .on(OTHERS, () => page(isArchived ? [old] : [busy, old]))
      .on(change, ({ body }) => {
        isArchived = (body as { status: string }).status === 'archived';
        return isArchived ? first.promise : Response.json(busy);
      });
    const { user } = open(server);
    // Messages outlive a page, so those of another test may still be there.
    for (const button of screen.queryAllByRole('button', { name: 'Dismiss' })) fireEvent.click(button);
    await user.click(await actions('Busy'));
    await user.click(screen.getByRole('menuitem', { name: 'Archive…' }));
    await user.click(await screen.findByRole('button', { name: 'Archive' }));
    await waitFor(async () => {
      expect((await sidebar()).queryByRole('link', { name: 'Busy' })).toBeNull();
    });
    // The server has not answered, so nothing says yet that it is done.
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    first.resolve(Response.json({ ...busy, status: 'archived' }));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    // The dialog lets go of the page a moment after it has closed.
    await waitFor(() => {
      expect(document.body.style.pointerEvents).not.toBe('none');
    });
    await user.click(undo);
    expect(await session('Busy')).toBeInTheDocument();
    expect(server.callsTo(change).map(({ body }) => body)).toEqual([
      { status: 'archived' },
      { status: 'open' },
    ]);
  });

  it('offers a viewer nothing that changes the session', async () => {
    const [acme] = ME.organizations;
    if (!acme) throw new Error('no organization');
    const viewer = { ...ME, organizations: [{ ...acme, role: 'viewer' as const }] };
    const server = new FakeServer(viewer).on(LIST, () => page([])).on(OTHERS, () => page([old]));
    const { user } = open(server);
    const button = await actions('Old');
    expect((await sidebar()).queryByRole('link', { name: 'New chat' })).toBeNull();
    await user.click(button);
    expect(screen.getAllByRole('menuitem').map(({ textContent }) => textContent)).toEqual([
      ...['Open', 'Open in new tab', 'Copy link', 'Pin'],
    ]);
  });
});

describe('the rail', () => {
  it('has the icons only, is remembered, and keeps the focus on its button', async () => {
    const server = serverWith([busy]);
    const { container, user, unmount } = open(server);
    await session('Busy');
    await user.click((await sidebar()).getByRole('button', { name: 'Collapse sidebar' }));
    const nav = await sidebar();
    expect(nav.getByRole('button', { name: 'Expand sidebar' })).toHaveFocus();
    expect(nav.queryByRole('link', { name: 'Busy' })).toBeNull();
    for (const name of ['New chat', 'Settings']) expect(nav.getByRole('link', { name })).toBeVisible();
    expect(nav.getByRole('button', { name: 'Search' })).toBeVisible();
    expect(nav.getByRole('button', { name: /^Account:/ })).toBeVisible();
    expect(await axeViolations(container)).toEqual([]);
    unmount();

    open(server);
    expect(await (await sidebar()).findByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'b', ctrlKey: true });
    expect(await session('Busy')).toBeInTheDocument();
  });
});

describe('the drawer of a narrow window', () => {
  it('has everything, whatever the rail is set to, and closes when a session is opened', async () => {
    localStorage.setItem(`yoke.sidebar.v1:${ME.user.id}`, JSON.stringify({ collapsed: true }));
    setWindowWidth(390);
    const { user, router } = open(serverWith([busy]));
    await screen.findByRole('heading', { level: 1, name: 'All sessions' });
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    expect(screen.getByRole('banner')).toHaveTextContent('Acme');
    await user.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
    const link = await within(drawer).findByRole('link', { name: 'Busy' });
    expect(within(drawer).queryByRole('button', { name: 'Collapse sidebar' })).toBeNull();
    expect(await axeViolations(drawer)).toEqual([]);
    await user.click(link);
    expect(router.state.location.pathname).toBe(`/o/acme/sessions/${busy.id}`);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('makes room for the search', async () => {
    setWindowWidth(390);
    const { user } = open(serverWith([busy]));
    await user.click(await screen.findByRole('button', { name: 'Open navigation' }));
    await user.click(await screen.findByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('combobox', { name: 'Search' })).toHaveFocus();
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull();
  });
});

describe('the menu of the person', () => {
  it('changes the theme and stays open to show it', async () => {
    const { user } = open(serverWith([]));
    await user.click(await screen.findByRole('button', { name: /^Account:.*Ada Lovelace.*Acme/ }));
    const menu = screen.getByRole('menu');
    expect(await axeViolations(menu)).toEqual([]);
    expect(within(menu).getByRole('menuitemradio', { name: 'Acme' })).toBeChecked();
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Dark' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(within(menu).getByRole('menuitemradio', { name: 'Dark' })).toBeChecked();
  });
});

describe('the search', () => {
  const openSearch = async (server: FakeServer) => {
    const view = open(server);
    await (await sidebar()).findByRole('button', { name: 'Search' });
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    return { ...view, input: await screen.findByRole('combobox', { name: 'Search' }) };
  };
  const highlighted = () => screen.getByRole('option', { selected: true });

  it('starts with what is recent, and opens what the arrow keys chose', async () => {
    const server = serverWith([]).on(LIST, () => page([busy, old]));
    const { router, user, input } = await openSearch(server);
    expect(input).toHaveFocus();
    const recent = await screen.findByRole('group', { name: 'Recent' });
    expect(within(recent).getAllByRole('option')).toHaveLength(2);
    expect(await axeViolations(screen.getByRole('dialog', { name: 'Search' }))).toEqual([]);
    expect(highlighted()).toHaveTextContent('Busy');
    await user.keyboard('{ArrowDown}');
    expect(highlighted()).toHaveTextContent('Old');
    expect(input).toHaveAttribute('aria-activedescendant', highlighted().id);
    await user.keyboard('{Enter}');
    expect(router.state.location.pathname).toBe(`/o/acme/sessions/${old.id}`);
    expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('main')).toHaveFocus();
    });
  });

  it('asks the API for a title, also of archived sessions', async () => {
    const server = serverWith([]).on(LIST, ({ query }) =>
      page(query.get('search') === 'log in' ? [{ ...old, title: 'Fix the log in', status: 'archived' }] : []),
    );
    const { user } = await openSearch(server);
    await user.keyboard(' log in ');
    const option = await screen.findByRole('option', { name: /Fix the log in/ });
    expect(option).toHaveTextContent('Archived');
    const asked = server.callsTo(LIST).filter(({ query }) => query.has('search'));
    expect(asked.at(-1)?.query.has('status')).toBe(false);
    // One question once the typing stopped, and not one for every letter.
    expect(asked).toHaveLength(1);
    await user.keyboard('zzz');
    expect(await screen.findByText('Nothing found.')).toBeInTheDocument();
  });

  it('leads to the settings, and Escape goes back to where the person was', async () => {
    const { router, user } = await openSearch(serverWith([]));
    await user.keyboard('settings: us');
    expect(highlighted()).toHaveTextContent('Settings: Usage');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/o/acme/sessions');
  });

  it('switches the organization', async () => {
    const server = serverWith([])
      .on('GET /api/v1/orgs/globex/sessions', () => page([]))
      .on('POST /api/v1/me/active-org', () => Response.json({}));
    const { router, user } = await openSearch(server);
    await user.keyboard('globex{Enter}');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/o/globex/sessions');
    });
  });
});

it('shows on the page of all sessions what is pinned', async () => {
  open(serverWith([]).on(LIST, () => page([kept, old])));
  const [first, second] = within(await screen.findByRole('list', { name: 'Sessions' })).getAllByRole(
    'listitem',
  );
  expect(first).toHaveTextContent('Pinned');
  expect(second).not.toHaveTextContent('Pinned');
});

it('uses Command instead of Ctrl on a Mac', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh)');
  open(serverWith([]));
  const search = await (await sidebar()).findByRole('button', { name: 'Search' });
  expect(search).toHaveTextContent('⌘K');
  fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
  expect(await screen.findByRole('dialog', { name: 'Search' })).toBeInTheDocument();
  vi.restoreAllMocks();
});
