import type { Activity, BackgroundProcess, Session, StoredSessionEvent } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations, setWindowWidth } from '@yoke/ui/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { listed, machine, ME, SESSION_IDS, sessions, TURN_ID } from '../../demo/demo-data.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { openTab, sessionPanel } from '../../testing/session-panel.ts';
import { activityOf, snapshotOf } from '../../testing/snapshot.ts';
// Loaded before the first test, see `renderApp`.
import '../chat/session-page.tsx';

const now = Date.now();
const example = sessions(now).find(({ id }) => id === SESSION_IDS.expiring);
if (!example) throw new Error('no example session');
const session: Session = { ...example, machine: machine(now) };
const path = `/api/v1/orgs/acme/sessions/${session.id}`;
const PROCESSES = `GET ${path}/processes`;
const OUTPUT = `GET ${path}/turns/${TURN_ID}/activities/c/output`;

const startedAt = new Date(now - 60_000).toISOString();
const agent = (change: Partial<Activity> = {}): StoredSessionEvent => ({
  ...{ v: 1, type: 'activity.updated', turnId: TURN_ID },
  activity: activityOf({ turnId: TURN_ID, id: 'a', title: 'Find callers', startedAt, ...change }),
});
const command = (change: Partial<Activity> = {}) =>
  agent({ id: 'c', kind: 'background_command', title: 'pnpm dev', detail: 'pnpm dev', ...change });
const prints = (tail: string): StoredSessionEvent => ({
  ...{ v: 1, type: 'activity.output', turnId: TURN_ID, activityId: 'c', tail },
});
const process = (change: Partial<BackgroundProcess> = {}): BackgroundProcess => ({
  ...{ id: '7-70', command: 'pnpm dev', cwd: '/workspace/web', startedAt, cpuPercent: 3 },
  ...{ memoryBytes: 50 * 1024 * 1024, ports: [5173], activity: { turnId: TURN_ID, id: 'c' } },
  ...change,
});
const turnStarted: StoredSessionEvent = { v: 1, type: 'turn.started', turnId: TURN_ID };

beforeEach(() => {
  localStorage.clear();
  setWindowWidth(1440);
});

async function open(
  events: StoredSessionEvent[],
  {
    processes = [],
    search = '',
    hasOutput = true,
  }: { processes?: BackgroundProcess[]; search?: string; hasOutput?: boolean } = {},
) {
  const server = new FakeServer({ ...ME, activeOrganizationSlug: 'acme' })
    .on(`GET ${path}`, () => Response.json(session))
    .on(`GET ${path}/connectors`, () => page([]))
    .on(`GET ${path}/access`, () => apiError(403, 'forbidden'))
    .on(`GET ${path}/usage`, () => apiError(500, 'internal'))
    .on(`GET ${path}/outputs`, () => apiError(500, 'internal'))
    .on('GET /api/v1/orgs/acme/sessions', () => page([listed(session)]))
    .on(PROCESSES, () => page(processes))
    .on(OUTPUT, () =>
      hasOutput
        ? Response.json({ text: 'first\nready\n', bytes: 90_000 })
        : apiError(422, 'workspace_failed'),
    );
  const app = renderApp(`/o/acme/sessions/${session.id}${search}`, server);
  await screen.findByRole('heading', { level: 1, name: session.title, hidden: true });
  const stream = app.streams.at(-1);
  if (!stream) throw new Error('no stream');
  stream.open();
  stream.send(
    snapshotOf([turnStarted, ...events], { session, activeTurn: { id: TURN_ID, status: 'running' } }),
  );
  return { ...app, server, stream };
}

describe('the background of a session', () => {
  it('has nothing of a machine that does not run any more', async () => {
    const left = process({ id: '8-80', command: 'python3 -m http.server', activity: null, ports: [8080] });
    const { stream } = await open([], { processes: [left] });
    await openTab('Overview');
    expect(await screen.findByRole('button', { name: /^Port 8080/ })).toBeInTheDocument();
    stream.send({ v: 1, type: 'machine.status', machine: machine(Date.now(), { status: 'paused' }) });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /^Port 8080/ })).not.toBeInTheDocument();
    });
  });

  it('is in the overview while there is something, with what the machine says about it', async () => {
    const left = process({ id: '8-80', command: 'python3 -m http.server', activity: null, ports: [] });
    const { server, stream, user } = await open([agent(), command(), prints('ready')], {
      processes: [process(), left],
    });
    const overview = within(await openTab('Overview'));
    const list = within(await overview.findByRole('list', { name: 'Background work' }));
    await list.findByText(/Left running/);
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('Find callersStarting'),
      expect.stringMatching(/pnpm devready · 3% CPU · 50 MB.*5173Stop$/),
      expect.stringContaining('python3 -m http.serverLeft running · 3% CPU · 50 MB'),
    ]);
    expect(await axeViolations(await sessionPanel())).toEqual([]);

    server.on(`POST ${path}/processes/8-80/stop`, () => new Response(null, { status: 204 }));
    await user.click(list.getByRole('button', { name: 'Stop python3 -m http.server' }));
    const question = screen.getByRole('alertdialog', { name: 'Stop this process?' });
    server.on(PROCESSES, () => page([process()]));
    await user.click(within(question).getByRole('button', { name: 'Stop it' }));
    await waitFor(() => {
      expect(list.queryByText(/Left running/)).toBeNull();
    });
    stream.send(agent({ status: 'completed', ending: 'finished', endedAt: new Date(now).toISOString() }));
    // What it found is in the conversation.
    await waitFor(() => {
      expect(list.queryByRole('button', { name: /Find callers/ })).toBeNull();
    });
    expect(overview.getByRole('region', { name: /^Background/ })).toHaveTextContent(/^Background1/);
    server.on(PROCESSES, () => page([]));
    stream.send(command({ status: 'cancelled', ending: 'stopped_by_user', endedAt: startedAt }));
    expect(overview.queryByRole('region', { name: /^Background/ })).toBeNull();
  });

  it('has no place when nothing runs, whatever has ended', async () => {
    const ended = { status: 'completed', ending: 'finished', endedAt: startedAt } as const;
    await open([agent(ended), command(ended)]);
    const overview = within(await openTab('Overview'));
    await overview.findByRole('region', { name: 'Agent' });
    expect(overview.queryByRole('region', { name: /^Background/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /subagent|background task/ })).toBeNull();
  });

  it('has what an earlier turn left running in the line above the composer as well', async () => {
    const left = process({ id: '8-80', command: 'python3 -m http.server', activity: null });
    const { user } = await open([agent()], { processes: [left] });
    await user.click(await screen.findByRole('button', { name: '1 subagent · 1 process' }));
    const panel = within(screen.getByRole('dialog', { name: 'Activity in this session' }));
    expect(panel.getByRole('button', { name: 'Stop python3 -m http.server' })).toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'Stop all' })).toBeInTheDocument();
  });

  it('opens an agent with all that it did, and leads back', async () => {
    const { router, stream, user } = await open([agent({ role: 'Explore' })]);
    const overview = within(await openTab('Overview'));
    await user.click(await overview.findByRole('button', { name: /^Subagent.*Find callers/ }));
    expect(router.state.location.search).toMatchObject({ view: 'overview', turn: TURN_ID, activity: 'a' });
    const panel = within(await sessionPanel());
    expect(panel.getByRole('button', { name: 'Back to the overview' })).toHaveFocus();
    stream.send({
      v: 1,
      type: 'activity.message',
      turnId: TURN_ID,
      activityId: 'a',
      text: 'Found **three**',
    });
    stream.send({
      ...{ v: 1, type: 'activity.progress', turnId: TURN_ID, activityId: 'a', tokens: 12_300 },
      ...{ model: 'small', at: new Date(now).toISOString() },
    });
    expect(panel.getByText('three')).toBeInTheDocument();
    expect(panel.getByText('Explore')).toBeInTheDocument();
    expect(panel.getByText('small')).toBeInTheDocument();
    expect(panel.getByText('12.3K')).toBeInTheDocument();
    expect(await axeViolations(await sessionPanel())).toEqual([]);
    await user.click(panel.getByRole('button', { name: 'Back to the overview' }));
    expect(await panel.findByRole('list', { name: 'Background work' })).toBeVisible();
  });

  it('shows what a command writes, from the machine while its turn goes on', async () => {
    const search = `?view=overview&turn=${TURN_ID}&activity=c`;
    const { stream, user } = await open([command(), prints('ready')], { processes: [process()], search });
    const panel = within(await sessionPanel());
    const output = within(await panel.findByRole('region', { name: 'Output' }));
    await output.findByText(/first\s+ready/);
    expect(output.getByText('Output, 87.9 KB')).toBeInTheDocument();
    expect(output.getByText('Only the end is shown here.')).toBeInTheDocument();
    expect(panel.getByText('/workspace/web')).toBeInTheDocument();
    await user.click(output.getByRole('button', { name: 'Pause' }));
    expect(output.getByRole('button', { name: 'Follow' })).toBeInTheDocument();
    expect(await axeViolations(await sessionPanel())).toEqual([]);

    const endedAt = new Date(now).toISOString();
    stream.send(command({ status: 'cancelled', ending: 'turn_ended', endedAt }));
    stream.send({ v: 1, type: 'turn.completed', turnId: TURN_ID, denied: [] });
    expect(await output.findByText(/These are the last lines/)).toBeInTheDocument();
    expect(output.queryByRole('button', { name: 'Follow' })).toBeNull();
  });

  it('falls back to the last lines when the machine has no answer', async () => {
    const search = `?view=overview&turn=${TURN_ID}&activity=c`;
    await open([command(), prints('only these')], { search, hasOutput: false });
    expect(await within(await sessionPanel()).findByText('only these')).toBeInTheDocument();
  });

  it('says what the one that did something last is doing, above the composer', async () => {
    const { stream } = await open([agent(), command()]);
    stream.send(prints('compiled'));
    const strip = screen.getByRole('button', { name: '1 subagent · 1 background task' });
    expect(strip).toHaveTextContent('pnpm dev: compiled');
    stream.send({ v: 1, type: 'activity.message', turnId: TURN_ID, activityId: 'a', text: 'Looking' });
    expect(strip).toHaveTextContent('Find callers: Looking');
  });

  it('stops everything after one question, and the main agent goes on', async () => {
    const { server, user } = await open([agent(), command()]);
    const all = `POST ${path}/turns/${TURN_ID}/activities/stop`;
    server.on(all, () => new Response(null, { status: 202 }));
    await user.click(await screen.findByRole('button', { name: '1 subagent · 1 background task' }));
    const panel = within(screen.getByRole('dialog', { name: 'Activity in this session' }));
    await user.click(panel.getByRole('button', { name: 'Stop all' }));
    const question = screen.getByRole('alertdialog', { name: 'Stop everything in the background?' });
    expect(question).toHaveTextContent('1 subagent, 1 background task. What they have not finished is lost.');
    expect(server.callsTo(all)).toHaveLength(0);
    await user.click(within(question).getByRole('button', { name: 'Stop all' }));
    await waitFor(() => {
      expect(server.callsTo(all)).toHaveLength(1);
    });
  });

  it('writes to an agent whose harness allows it, and keeps the text when that fails', async () => {
    const search = `?view=overview&turn=${TURN_ID}&activity=a`;
    const { server, user } = await open([agent({ takesMessages: true })], { search });
    const write = `POST ${path}/turns/${TURN_ID}/activities/a/messages`;
    server.on(write, () => apiError(409, 'conflict'));
    const panel = within(await sessionPanel());
    const box = await panel.findByRole('textbox', { name: 'Write to Find callers' });
    expect(box).toHaveAccessibleDescription(/^Takes over this subagent/);
    await user.type(box, 'Only the tests{Enter}');
    expect(await screen.findByText('The subagent did not get it')).toBeInTheDocument();
    expect(box).toHaveValue('Only the tests');
    server.on(write, () => new Response(null, { status: 202 }));
    await user.click(panel.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(box).toHaveValue('');
    });
    expect(server.callsTo(write).map(({ body }) => body)).toEqual([
      { body: 'Only the tests' },
      { body: 'Only the tests' },
    ]);
    expect(await axeViolations(await sessionPanel())).toEqual([]);
  });

  it('brings one into the conversation where nobody can write to it, and says why', async () => {
    const search = `?view=overview&turn=${TURN_ID}&activity=a`;
    const { server, user } = await open([agent()], { search });
    const panel = within(await sessionPanel());
    await panel.findByText(/lets only its main agent write to a subagent/);
    expect(panel.queryByRole('textbox')).toBeNull();
    await user.click(panel.getByRole('button', { name: 'Bring into the conversation' }));
    expect(screen.getByText('About: Find callers')).toBeInTheDocument();
    const send = `POST ${path}/messages`;
    const ids = { messageId: crypto.randomUUID(), turnId: crypto.randomUUID() };
    server.on(send, () => Response.json(ids, { status: 202 }));
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Use it{Enter}');
    expect(server.callsTo(send)[0]?.body).toMatchObject({
      body: 'Use it',
      about: { turnId: TURN_ID, activityId: 'a' },
    });
    // The sent message says so now, and the next one is about nothing.
    expect(screen.queryByRole('button', { name: 'Not about it' })).toBeNull();
    expect(screen.getByText('About: Find callers')).toBeInTheDocument();
  });
});
