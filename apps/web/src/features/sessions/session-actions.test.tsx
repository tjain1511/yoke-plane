import type { Me, Role, SessionListItem } from '@yoke/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { openTurn, readableEvents } from '../../api/stored-events.ts';
import { COLLEAGUE_ID, listed, machine, ME, sessions } from '../../demo/demo-data.ts';
import { apiError, deferred, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { actionsOf, changeObstacle } from './session-actions.ts';

const ORG = '/api/v1/orgs/acme/sessions';
const LIST = `GET ${ORG}`;
const [example] = sessions(Date.now()).map(listed);
if (!example) throw new Error('no example session');
const item = (number: number, change: Partial<SessionListItem> = {}): SessionListItem => ({
  ...example,
  id: `00000000-0000-4000-8098-${String(number).padStart(12, '0')}`,
  title: `Session ${String(number)}`,
  machine: null,
  state: 'idle',
  ...change,
});
const running = machine(Date.now());
const PROVIDER = { id: example.id, kind: 'local', name: 'Local' } as const;
const [one, two, three] = [item(1, { machine: running }), item(2), item(3)];
const foreign = item(4, { ownerUserId: COLLEAGUE_ID, machine: running });

const as = (role: Role): Me => ({
  ...ME,
  activeOrganizationSlug: 'acme',
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});
const pathOf = ({ id }: SessionListItem) => `${ORG}/${id}`;
const noContent = () => new Response(null, { status: 204 });
/** With a list that remembers what was changed. */
function serverWith(items: SessionListItem[], me = as('member')) {
  const now = new Map(items.map((session) => [session.id, session]));
  const server = new FakeServer(me).on(LIST, ({ query }) =>
    page([...now.values()].filter(({ status }) => status === query.get('status'))),
  );
  for (const { id } of items) {
    const change = (to: Partial<SessionListItem>) => {
      const session = { ...example, ...now.get(id), ...to } as SessionListItem;
      now.set(id, session);
      return session;
    };
    server
      .on(`PATCH ${ORG}/${id}`, ({ body }) => Response.json(change(body as Partial<SessionListItem>)))
      .on(`POST ${ORG}/${id}/end`, () => Response.json(change({ status: 'archived' }), { status: 202 }))
      .on(`PUT ${ORG}/${id}/pin`, () => (change({ pinned: true }), noContent()))
      .on(`DELETE ${ORG}/${id}/pin`, () => (change({ pinned: false }), noContent()));
  }
  return server;
}
const open = (server: FakeServer, search = '') => renderApp(`/o/acme/sessions${search}`, server);
const list = () => screen.findByRole('list', { name: 'Sessions' });
const titles = async () =>
  within(await list())
    .getAllByRole('link')
    .map(({ textContent }) => textContent);
const more = async (title: string) =>
  within(await list()).findByRole('button', { name: `More options for ${title}` });
const items = () => screen.getAllByRole('menuitem').map(({ textContent }) => textContent);

// Messages outlive a page.
afterEach(() => {
  for (const button of screen.queryAllByRole('button', { name: 'Dismiss' })) fireEvent.click(button);
});

describe('what is offered', () => {
  const flat = (change: Partial<SessionListItem>, ...rest: ['write' | 'viewer' | 'not_owner', boolean?]) =>
    actionsOf(item(9, change), ...rest).flat();
  const links = ['open', 'open_tab', 'copy_link'];

  it.each([
    ['idle, without a machine', {}, [...links, 'pin', 'rename', 'start_machine', 'clear', 'move', 'archive']],
    [
      'working, pinned',
      { state: 'working', pinned: true, machine: running },
      [...links, 'unpin', 'rename', 'stop', 'pause', 'clear', 'move', 'archive', 'end'],
    ],
    [
      'on a machine that cannot be paused',
      { machine: running, provider: { ...PROVIDER, canPause: false } },
      [...links, 'pin', 'rename', 'clear', 'move', 'archive', 'end'],
    ],
    [
      'paused',
      { machine: { ...running, status: 'paused' } },
      [...links, 'pin', 'rename', 'wake', 'clear', 'move', 'archive', 'end'],
    ],
    [
      'with a new answer',
      { unread: true, machine: { ...running, status: 'booting' } },
      [...links, 'pin', 'mark_read', 'rename', 'clear', 'move', 'archive', 'end'],
    ],
    ['archived', { status: 'archived', state: 'archived' }, [...links, 'pin', 'rename', 'move', 'reopen']],
    [
      'with a machine that goes away',
      { machine: { ...running, status: 'destroying' } },
      [...links, 'pin', 'rename', 'start_machine', 'clear', 'move', 'archive'],
    ],
  ] as const)('for a session that is %s', (_name, change, expected) => {
    expect(flat(change, 'write')).toEqual(expected);
  });

  it('is only to look at and to pin for who may not write', () => {
    for (const access of ['viewer', 'not_owner'] as const) {
      expect(flat({ state: 'working', machine: running }, access)).toEqual([...links, 'pin']);
    }
  });

  it('leaves out what makes no sense on the page of the session', () => {
    expect(flat({ unread: true }, 'write', true)).toEqual([
      ...['open_tab', 'copy_link', 'pin', 'rename', 'start_machine', 'clear', 'move', 'archive'],
    ]);
  });

  it('says why a session is left out of a change to several', () => {
    expect(changeObstacle('archive', one, 'write')).toBeNull();
    expect(changeObstacle('end', two, 'write')).toBe('It has no machine to end.');
    expect(changeObstacle('end', foreign, 'not_owner')).toBe('It belongs to someone else.');
    expect(changeObstacle('archive', one, 'viewer')).toBe('Your role can only read sessions.');
    expect(changeObstacle('pin', { ...one, pinned: true }, 'viewer')).toBe('It is pinned already.');
  });
});

it('finds the turn to stop in the latest events', () => {
  const [first, second] = [item(1).id, item(2).id];
  const events = (...all: object[]) =>
    readableEvents(
      all.map((event, index) => ({
        seq: index + 1,
        at: new Date().toISOString(),
        event: { v: 1, ...event },
      })),
    );
  const all = events(
    { type: 'turn.started', turnId: first },
    { type: 'turn.interrupted', turnId: first },
    { type: 'message.delta', turnId: second, text: 'a' },
  );
  expect(all).toHaveLength(3);
  expect(openTurn(all)).toBe(second);
  expect(openTurn(all.slice(0, 2))).toBeUndefined();
});

describe('the menu of a row', () => {
  it('opens with the keyboard, and gives the focus back', async () => {
    const { container, user, router } = open(serverWith([one, two]));
    const button = await more('Session 1');
    button.focus();
    await user.keyboard('{Enter}');
    expect(items()).toEqual([
      ...['Open', 'Open in new tab', 'Copy link', 'Pin', 'Rename…'],
      ...['Pause machine', 'Clear conversation…', 'Move to another provider…'],
      ...['Archive…', 'End session…'],
    ]);
    expect(await axeViolations(screen.getByRole('menu'))).toEqual([]);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(button).toHaveFocus();
    });
    expect(await axeViolations(container)).toEqual([]);
    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}');
    expect(router.state.location.pathname).toBe(`/o/acme/sessions/${one.id}`);
  });

  it('is there for a right click too', async () => {
    const { user } = open(serverWith([one, two]));
    fireEvent.contextMenu(await within(await list()).findByRole('link', { name: 'Session 2' }));
    expect(await screen.findByRole('menu', { name: 'More options for Session 2' })).toBeInTheDocument();
    expect(items()).toContain('Archive…');
    await user.keyboard('{Escape}');
    const button = await more('Session 2');
    await waitFor(() => {
      expect(button).toHaveFocus();
    });
  });

  it('copies the address', async () => {
    const { user } = open(serverWith([one]));
    await user.click(await more('Session 1'));
    await user.click(screen.getByRole('menuitem', { name: 'Copy link' }));
    expect(await screen.findByText('Link copied')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/o/acme/sessions/${one.id}`);
  });

  it('archives at once, goes to the next row, and takes it back', async () => {
    const { user } = open(serverWith([one, two]));
    await user.click(await more('Session 1'));
    await user.click(screen.getByRole('menuitem', { name: 'Archive…' }));
    await user.click(await screen.findByRole('button', { name: 'Archive' }));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    expect(await titles()).toEqual(['Session 2']);
    expect(await more('Session 2')).toHaveFocus();
    await waitFor(() => {
      expect(document.body.style.pointerEvents).not.toBe('none');
    });
    await user.click(undo);
    await waitFor(async () => {
      expect(await titles()).toEqual(['Session 1', 'Session 2']);
    });
  });

  it('shows a pin before the answer, and takes it away when it was refused', async () => {
    const answer = deferred<Response>();
    const server = serverWith([two]).on(`PUT ${pathOf(two)}/pin`, () => answer.promise);
    const { user } = open(server);
    await user.click(await more('Session 2'));
    await user.click(screen.getByRole('menuitem', { name: 'Pin' }));
    await waitFor(async () => {
      expect(await list()).toHaveTextContent('Pinned');
    });
    answer.resolve(apiError(500, 'internal', 'Not now.'));
    expect(await screen.findByText('The session was not pinned')).toBeInTheDocument();
    expect(await list()).not.toHaveTextContent('Pinned');
  });

  it('ends after a question, and says when that failed', async () => {
    const { user } = open(serverWith([one]).on(`POST ${pathOf(one)}/end`, () => apiError(500, 'internal')));
    await user.click(await more('Session 1'));
    await user.click(screen.getByRole('menuitem', { name: 'End session…' }));
    const question = await screen.findByRole('alertdialog', { name: 'End this session?' });
    await user.click(within(question).getByRole('button', { name: 'End session' }));
    expect(await within(question).findByText('The session was not ended')).toBeInTheDocument();
    await user.click(within(question).getByRole('button', { name: 'Keep it' }));
    const button = await more('Session 1');
    await waitFor(() => {
      expect(button).toHaveFocus();
    });
  });

  it('stops the turn that the events name', async () => {
    const turnId = item(7).id;
    const busy = { ...one, state: 'working' as const };
    const stop = `POST ${pathOf(one)}/turns/${turnId}/interrupt`;
    const event = { v: 1, type: 'turn.started', turnId };
    const server = serverWith([busy])
      .on(`GET ${pathOf(one)}/timeline`, () => page([{ seq: 1, at: new Date().toISOString(), event }]))
      .on(stop, () => Response.json({}, { status: 202 }));
    const { user } = open(server);
    await user.click(await more('Session 1'));
    expect(screen.getByRole('menuitem', { name: /^Move/ })).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('menuitem', { name: 'Stop the agent' }));
    expect(await screen.findByText('The agent was asked to stop')).toBeInTheDocument();
    expect(server.callsTo(stop)).toHaveLength(1);
  });
});

describe('the machine from the menu of a row', () => {
  const paused = item(5, { machine: { ...running, status: 'paused' } });
  const neverHad = item(6);
  it.each([
    ['Pause machine', one, 'pause', 'The machine is pausing', undefined],
    ['Wake machine', paused, 'wake', 'The machine is waking up', { startNew: false }],
    ['Start machine', neverHad, 'wake', 'The machine is starting', { startNew: true }],
  ])('%s asks the server, and then says so', async (label, session, command, said, body) => {
    const asked: unknown[] = [];
    const server = serverWith([session]).on(`POST ${pathOf(session)}/machine/${command}`, (request) => {
      asked.push(request.body);
      return Response.json({ ...example, ...session }, { status: 202 });
    });
    const { user } = open(server);
    await user.click(await more(session.title));
    await user.click(screen.getByRole('menuitem', { name: new RegExp(`^${label}`) }));
    expect(await screen.findByText(said)).toBeInTheDocument();
    expect(asked).toEqual([body]);
  });
});

describe('several at once', () => {
  const start = async (server: FakeServer, search?: string) => {
    const view = open(server, search);
    await list();
    await view.user.click(screen.getByRole('button', { name: 'Select' }));
    return view;
  };
  const bar = () => within(screen.getByRole('region', { name: 'Selected sessions' }));
  const box = (title: string) => screen.getByRole('checkbox', { name: `Select ${title}` });

  it('are chosen one by one, as a range, or all', async () => {
    const { container, user } = await start(serverWith([one, two, three]));
    expect(bar().getByRole('status')).toHaveTextContent('0 selected');
    expect(bar().getByRole('button', { name: 'Archive' })).toHaveAttribute('aria-disabled', 'true');
    await user.click(box('Session 1'));
    await user.keyboard('{Shift>}');
    await user.click(box('Session 3'));
    await user.keyboard('{/Shift}');
    expect(bar().getByRole('status')).toHaveTextContent('3 selected');
    expect(bar().getByRole('checkbox', { name: 'Select all shown' })).toBeChecked();
    await user.click(box('Session 2'));
    expect(bar().getByRole('checkbox', { name: 'Select all shown' })).toBePartiallyChecked();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(bar().getByRole('checkbox', { name: 'Select all shown' }));
    expect(bar().getByRole('status')).toHaveTextContent('3 selected');
    await user.click(bar().getByRole('button', { name: 'Stop selecting' }));
    expect(screen.queryByRole('region', { name: 'Selected sessions' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Select' })).toHaveFocus();
  });

  it('are archived after one question, with a line for what was refused, and back again', async () => {
    const server = serverWith([one, two, three]).on(`PATCH ${pathOf(two)}`, () =>
      apiError(409, 'conflict', 'It is being moved.'),
    );
    const { user } = await start(server);
    await user.click(bar().getByRole('checkbox', { name: 'Select all shown' }));
    await user.click(bar().getByRole('button', { name: 'Archive' }));
    const question = await screen.findByRole('alertdialog', { name: 'Archive 3 sessions?' });
    expect(await axeViolations(question)).toEqual([]);
    await user.click(within(question).getByRole('button', { name: 'Archive 3 sessions' }));
    const result = await screen.findByRole('alert');
    expect(result).toHaveTextContent('2 sessions archived, 1 not');
    expect(result).toHaveTextContent('“Session 2”: It is being moved.');
    expect(await titles()).toEqual(['Session 2']);
    // What was refused can be tried again.
    expect(bar().getByRole('status')).toHaveTextContent('1 selected');
    await user.click(within(result).getByRole('button', { name: 'Undo' }));
    await waitFor(async () => {
      expect(await titles()).toEqual(['Session 1', 'Session 2', 'Session 3']);
    });
  });

  it('are ended only where that is possible, and the others say why not', async () => {
    const server = serverWith([one, two, foreign], as('admin'));
    const { user } = await start(server, '?owner=all');
    await user.click(bar().getByRole('checkbox', { name: 'Select all shown' }));
    await user.click(bar().getByRole('button', { name: 'End' }));
    const question = await screen.findByRole('alertdialog', { name: 'End 1 session?' });
    expect(question).toHaveAccessibleDescription(/2 of your selection cannot be ended/);
    await user.click(within(question).getByRole('button', { name: 'End 1 session' }));
    const result = await screen.findByRole('alert');
    expect(result).toHaveTextContent('1 session ended, 2 not');
    expect(result).toHaveTextContent('“Session 2”: It has no machine to end.');
    expect(result).toHaveTextContent('“Session 4”: It belongs to someone else.');
    expect(within(result).queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(server.callsTo(`POST ${pathOf(foreign)}/end`)).toEqual([]);
  });

  it('say how far they are, few at a time', async () => {
    const many = Array.from({ length: 6 }, (_, index) => item(index + 1));
    const server = serverWith(many);
    const answers = many.map(() => deferred<Response>());
    for (const [index, session] of many.entries()) {
      const answer = answers[index];
      if (answer) server.on(`PUT ${pathOf(session)}/pin`, () => answer.promise);
    }
    const { user } = await start(server);
    await user.click(bar().getByRole('checkbox', { name: 'Select all shown' }));
    await user.click(bar().getByRole('button', { name: 'Pin' }));
    await user.click(await screen.findByRole('button', { name: 'Pin 6 sessions' }));
    const asked = () => server.calls.filter(({ route }) => route.startsWith('PUT ')).length;
    await waitFor(() => {
      expect(asked()).toBe(4);
    });
    answers[0]?.resolve(noContent());
    expect(await screen.findByText('1 of 6')).toBeInTheDocument();
    expect(asked()).toBe(5);
    for (const answer of answers) answer.resolve(noContent());
    expect(await screen.findByText('6 sessions pinned')).toBeInTheDocument();
  });
});
