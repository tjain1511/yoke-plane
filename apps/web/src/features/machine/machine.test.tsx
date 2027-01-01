import type { AccessOpened, AccessState, MachineView, Role, Session } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listed, machine, ME, sessions } from '../../demo/demo-data.ts';
import { accessRoute } from '../../demo/demo-terminal.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { snapshotOf } from '../../testing/snapshot.ts';
import { canPause, needOf } from './machine-need.ts';
// Loaded before the first test, see `renderApp`.
import '../chat/session-page.tsx';

// A machine is waited for before anything is drawn, and jsdom could not draw it.
vi.mock('../terminal/terminal-screen.tsx', () => ({ default: () => null }));

const now = Date.now();
const [example] = sessions(now);
if (!example) throw new Error('no example session');
const withMachine = (change: Partial<MachineView> | null): Session => ({
  ...example,
  title: 'Fix the page',
  machine: change && machine(now, change),
});
const paused = withMachine({ status: 'paused', idleDeadlineAt: null });
const gone = withMachine({ status: 'destroyed', idleDeadlineAt: null, failure: 'idle_no_pause' });
const path = `/api/v1/orgs/acme/sessions/${example.id}`;
const WAKE = `POST ${path}/machine/wake`;
const PAUSE = `POST ${path}/machine/pause`;
const OPEN = `POST ${path}/access`;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

async function openSession(session: Session, role: Role = 'member') {
  let shown = session;
  const server = new FakeServer({
    ...ME,
    organizations: ME.organizations.map((organization) => ({ ...organization, role })),
  })
    .on(`GET ${path}`, () => Response.json(shown))
    .on(`GET ${path}/connectors`, () => page([]))
    .on(`GET ${path}/access`, async () =>
      Response.json((await accessRoute(shown, 'GET').json()) as AccessState),
    )
    .on(OPEN, async ({ body }) =>
      Response.json((await accessRoute(shown, 'POST', { body }).json()) as AccessOpened, { status: 201 }),
    )
    .on(WAKE, () => Response.json(shown, { status: 202 }))
    .on('GET /api/v1/orgs/acme/sessions', () => page([listed(session)]));
  const app = renderApp(`/o/acme/sessions/${session.id}`, server);
  await screen.findByRole('heading', { level: 1, name: session.title });
  app.streams.at(-1)?.open();
  app.streams.at(-1)?.send(
    snapshotOf(session.machine ? [{ v: 1, type: 'machine.status', machine: session.machine }] : [], {
      session,
    }),
  );
  /** What the worker and the runtime would report. */
  const machineIs = (change: Partial<MachineView>) => {
    const next = machine(now, change);
    shown = { ...shown, machine: next };
    app.streams.at(-1)?.send({ v: 1, type: 'machine.status', machine: next });
  };
  return { ...app, server, machineIs };
}
const chip = () => screen.getByRole('button', { name: /^Status: / });
const desktop = () => screen.findByRole('region', { name: 'Desktop' });

it('knows what it takes to have a machine', () => {
  const need = (status: MachineView['status']) => needOf(withMachine({ status }));
  expect(need('running')).toBe('nothing');
  expect([need('paused'), need('pausing')]).toEqual(['wake', 'wake']);
  expect([need('booting'), need('resuming')]).toEqual(['patience', 'patience']);
  expect([need('destroying'), need('destroyed'), need('failed')]).toEqual(['start', 'start', 'start']);
  expect(needOf(withMachine(null))).toBe('start');
  expect(needOf({ ...paused, status: 'archived' })).toBeNull();
  const provider = { id: example.projectId, kind: 'local' as const, name: 'here', canPause: true };
  const running = { ...withMachine({}), provider };
  expect(canPause(running)).toBe(true);
  expect(canPause({ ...running, provider: { ...provider, canPause: false } })).toBe(false);
  expect(canPause(paused)).toBe(false);
});

describe('the status in the header', () => {
  it('wakes a paused machine, and follows it until it runs', async () => {
    const { user, server, machineIs, container } = await openSession(paused);
    await user.click(chip());
    expect(await axeViolations(screen.getByRole('menu'))).toEqual([]);
    await user.click(screen.getByRole('menuitem', { name: /^Wake machine/ }));
    expect(server.callsTo(WAKE)).toMatchObject([{ body: { startNew: false } }]);
    // Once is enough.
    await user.click(chip());
    expect(screen.queryByRole('menuitem', { name: /^Wake machine/ })).toBeNull();
    await user.keyboard('{Escape}');
    machineIs({ status: 'resuming' });
    expect(chip()).toHaveAccessibleName('Status: Waking up');
    machineIs({ status: 'running' });
    await waitFor(() => {
      expect(chip()).not.toHaveAccessibleName('Status: Waking up');
    });
    expect(await axeViolations(container)).toEqual([]);
  });

  it('pauses a running machine, but not while the agent works', async () => {
    const running = withMachine({});
    const { user, server, streams } = await openSession(running);
    server.on(PAUSE, () => Response.json({ ...running, machine: machine(now, { status: 'pausing' }) }));
    await user.click(chip());
    await user.click(screen.getByRole('menuitem', { name: /^Pause now/ }));
    expect(server.callsTo(PAUSE)).toHaveLength(1);
    await waitFor(() => {
      expect(chip()).toHaveAccessibleName(/Paus/);
    });
    const turnId = '00000000-0000-4000-8000-000000000001';
    streams.at(-1)?.send({ v: 1, type: 'machine.status', machine: machine(now) });
    streams.at(-1)?.send({ v: 1, type: 'turn.started', turnId });
    await user.click(chip());
    expect(screen.getByRole('menuitem', { name: /^Pause now/ })).toHaveAttribute('aria-disabled', 'true');
  });

  it('only tells people who may not write', async () => {
    await openSession(paused, 'viewer');
    expect(screen.queryByRole('button', { name: /^Status: / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Wake machine' })).toBeNull();
  });
});

describe('a machine that is gone', () => {
  it('is replaced only after a question that says what is lost', async () => {
    const { user, server, machineIs } = await openSession(gone);
    await user.click(screen.getByRole('button', { name: 'Start machine' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Start a new machine?' });
    expect(dialog).toHaveTextContent('its files with it');
    await user.click(within(dialog).getByRole('button', { name: 'Not now' }));
    expect(server.callsTo(WAKE)).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Start machine' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Start machine' }),
    );
    expect(server.callsTo(WAKE)).toMatchObject([{ body: { startNew: true } }]);
    expect(await screen.findByText('The machine is starting')).toBeInTheDocument();
    machineIs({ status: 'booting', generation: 2 });
    expect(screen.queryByRole('button', { name: 'Start machine' })).toBeNull();
  });

  it('asks as well when it went away just before', async () => {
    const { user, server } = await openSession(paused);
    server.on(WAKE, () => apiError(409, 'machine_gone'));
    await user.click(screen.getByRole('button', { name: 'Wake machine' }));
    expect(await screen.findByRole('alertdialog', { name: 'Start a new machine?' })).toBeInTheDocument();
  });

  it('is no question where there never was one', async () => {
    const { user, server } = await openSession(withMachine(null));
    await user.click(chip());
    await user.click(screen.getByRole('menuitem', { name: /^Start machine/ }));
    expect(server.callsTo(WAKE)).toMatchObject([{ body: { startNew: true } }]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('the terminal and the desktop', () => {
  it('say why it could not be woken, and can be tried again', async () => {
    const { user, server } = await openSession(paused);
    server.on(WAKE, () => apiError(429, 'budget_exceeded', 'The machine hours are used up.'));
    await user.click(await screen.findByRole('button', { name: 'Terminal' }));
    const panel = within(await screen.findByRole('region', { name: 'Terminal' }));
    expect(await panel.findByRole('alert')).toHaveTextContent('The machine hours are used up.');
    await user.click(panel.getByRole('button', { name: 'Wake machine' }));
    expect(server.callsTo(WAKE)).toHaveLength(2);
  });

  it('can be closed while they wait', async () => {
    const { user } = await openSession(paused);
    await user.click(await screen.findByRole('button', { name: 'Terminal' }));
    const panel = await screen.findByRole('region', { name: 'Terminal' });
    await user.click(await within(panel).findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
  });

  it('open the desktop as soon as the machine runs, after one click', async () => {
    const { user, server, machineIs, container, sockets } = await openSession(paused);
    await user.click(await screen.findByRole('button', { name: 'Desktop' }));
    expect(server.callsTo(WAKE)).toHaveLength(1);
    expect(await desktop()).toHaveTextContent('The machine is waking up');
    expect(await axeViolations(container)).toEqual([]);
    expect(server.callsTo(OPEN)).toHaveLength(0);
    machineIs({ status: 'resuming' });
    machineIs({ status: 'running' });
    await waitFor(() => {
      expect(server.callsTo(OPEN)[0]?.body).toMatchObject({ kind: 'desktop' });
      expect(sockets).toHaveLength(1);
    });
    // It goes with the machine, and says so in the same place.
    machineIs({ status: 'paused', idleDeadlineAt: null });
    expect(await desktop()).toHaveTextContent('The machine is paused');
    expect(within(await desktop()).getByRole('button', { name: 'Wake machine' })).toBeInTheDocument();
  });
});
