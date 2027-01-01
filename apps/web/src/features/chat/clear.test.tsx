import type { Session, StoredSessionEvent } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { listed, machine, ME, sessions } from '../../demo/demo-data.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { snapshotOf, stored } from '../../testing/snapshot.ts';
// Loaded before the first test, see `renderApp`.
import './session-page.tsx';

const now = Date.now();
const [example] = sessions(now);
if (!example) throw new Error('no example session');
const session: Session = { ...example, title: 'Fix the page', machine: machine(now) };
const path = `/api/v1/orgs/acme/sessions/${session.id}`;
const CLEAR = `POST ${path}/clear`;
const TIMELINE = `GET ${path}/timeline`;
const TURN = '00000000-0000-4000-8000-000000000001';

const said = (seq: number, body: string): StoredSessionEvent => ({
  v: 1,
  type: 'message.created',
  message: {
    ...{ id: `00000000-0000-4000-8000-${String(100 + seq).padStart(12, '0')}`, seq, body },
    ...{ role: 'user', turnId: null, createdAt: new Date(now).toISOString() },
  },
});
const cleared: StoredSessionEvent = { v: 1, type: 'session.cleared', throughSeq: 1 };

beforeEach(() => {
  localStorage.clear();
});

async function openChat(
  events: StoredSessionEvent[],
  rest: Omit<Parameters<typeof snapshotOf>[1], 'session'> = {},
) {
  const server = new FakeServer(ME)
    .on(`GET ${path}`, () => Response.json(session))
    .on(`GET ${path}/connectors`, () => page([]))
    .on(`GET ${path}/access`, () => apiError(403, 'forbidden'))
    .on(CLEAR, () => Response.json({ cleared: true }))
    .on('GET /api/v1/orgs/acme/sessions', () => page([listed(session)]));
  const app = renderApp(`/o/acme/sessions/${session.id}`, server);
  await screen.findByRole('heading', { level: 1, name: session.title });
  const stream = app.streams.at(-1);
  if (!stream) throw new Error('the page opened no stream');
  stream.open();
  stream.send(snapshotOf(events, { session, ...rest }));
  return { ...app, server, stream, input: screen.getByRole('textbox', { name: 'Message' }) };
}
const dialog = () => screen.findByRole('alertdialog', { name: 'Clear the conversation?' });
const divider = () => screen.findByRole('separator', { name: 'Conversation cleared' });

describe('/clear', () => {
  it('is offered with every harness, asks, and is never sent to the agent', async () => {
    const { user, server, stream, input, container } = await openChat([said(1, 'The colour is teal')]);
    await user.type(input, '/cl');
    expect(screen.getByRole('option', { name: /^\/clear/ })).toBeInTheDocument();
    await user.type(input, 'ear{Enter}');
    expect(input).toHaveValue('');
    const question = await dialog();
    expect(question).toHaveTextContent('This cannot be undone');
    expect(question).toHaveTextContent('No message is deleted');
    expect(await axeViolations(question)).toEqual([]);
    await user.click(within(question).getByRole('button', { name: 'Clear conversation' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(server.callsTo(CLEAR)).toHaveLength(1);
    expect(server.callsTo(`POST ${path}/messages`)).toHaveLength(0);

    stream.send(cleared);
    expect(await divider()).toHaveTextContent('the agent no longer remembers what is above');
    expect(screen.queryByText('The colour is teal')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show earlier messages' }));
    expect(await screen.findByText('The colour is teal')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('can be taken back before it happens', async () => {
    const { user, server, input } = await openChat([said(1, 'Hi')]);
    await user.type(input, '/clear{Enter}');
    await user.click(within(await dialog()).getByRole('button', { name: 'Keep it' }));
    await waitFor(() => {
      expect(input).toHaveFocus();
    });
    expect(server.callsTo(CLEAR)).toHaveLength(0);
  });

  it('stops the agent first while it works', async () => {
    const turn: StoredSessionEvent = { v: 1, type: 'turn.started', turnId: TURN };
    const { user, server, input } = await openChat([said(1, 'Hi'), turn], {
      activeTurn: { id: TURN, status: 'running' },
    });
    const done: StoredSessionEvent = { v: 1, type: 'turn.interrupted', turnId: TURN, reason: 'user' };
    let stopped = false;
    server
      .on(TIMELINE, () => page(stored([said(1, 'Hi'), turn, ...(stopped ? [done] : [])])))
      .on(`POST ${path}/turns/${TURN}/interrupt`, () => {
        stopped = true;
        return Response.json({}, { status: 202 });
      });
    await user.type(input, '/clear{Enter}');
    await user.click(within(await dialog()).getByRole('button', { name: 'Stop and clear' }));
    await waitFor(
      () => {
        expect(server.callsTo(CLEAR)).toHaveLength(1);
      },
      { timeout: 3_000 },
    );
    expect(server.callsTo(`POST ${path}/turns/${TURN}/interrupt`)).toHaveLength(1);
  });

  it('says why nothing was cleared', async () => {
    const { user, server, input } = await openChat([said(1, 'Hi')]);
    server.on(CLEAR, () => apiError(409, 'session_busy', 'A turn is running.'));
    await user.type(input, '/clear{Enter}');
    await user.click(within(await dialog()).getByRole('button', { name: 'Clear conversation' }));
    expect(await within(await dialog()).findByRole('alert')).toHaveTextContent('A turn is running.');
  });
});

it('folds only what is above the last clear, and loads what is missing', async () => {
  const { user, server } = await openChat([], {
    timeline: stored([cleared, said(2, 'Since then')], 10),
    hasMore: true,
  });
  expect(screen.getByText('Since then')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Load earlier' })).toBeNull();
  server.on(TIMELINE, () => page(stored([said(1, 'Long ago')])));
  await user.click(screen.getByRole('button', { name: 'Show earlier messages' }));
  expect(await screen.findByText('Long ago')).toBeInTheDocument();
});
