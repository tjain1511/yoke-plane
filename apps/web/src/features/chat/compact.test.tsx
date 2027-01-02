import type { HarnessKind, Session, StoredSessionEvent } from '@yoke/contracts';
import { screen, waitFor } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { beforeEach, expect, it } from 'vitest';
import { listed, machine, ME, sessions } from '../../demo/demo-data.ts';
import { harnessModels } from '../../demo/demo-models.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { snapshotOf } from '../../testing/snapshot.ts';
// Loaded before the first test, see `renderApp`.
import './session-page.tsx';

const now = Date.now();
const [example] = sessions(now);
if (!example) throw new Error('no example session');
const path = `/api/v1/orgs/acme/sessions/${example.id}`;
const MESSAGES = `POST ${path}/messages`;
const TURN = '00000000-0000-4000-8000-000000000001';

beforeEach(() => {
  localStorage.clear();
});

async function openChat(harness: HarnessKind, events: StoredSessionEvent[] = []) {
  const session: Session = { ...example, harness, title: 'Fix the page', machine: machine(now) } as Session;
  const server = new FakeServer(ME)
    .on(`GET ${path}`, () => Response.json(session))
    .on(`GET ${path}/connectors`, () => page([]))
    .on(`GET ${path}/access`, () => apiError(403, 'forbidden'))
    .on('GET /api/v1/orgs/acme/harness-models', () => page(harnessModels()))
    .on(MESSAGES, () => Response.json({ messageId: TURN, turnId: TURN }, { status: 202 }))
    .on('GET /api/v1/orgs/acme/sessions', () => page([listed(session)]));
  const app = renderApp(`/o/acme/sessions/${session.id}`, server);
  await screen.findByRole('heading', { level: 1, name: session.title });
  const stream = app.streams.at(-1);
  if (!stream) throw new Error('the page opened no stream');
  stream.open();
  stream.send(snapshotOf(events, { session }));
  return { ...app, server, stream, input: screen.getByRole('textbox', { name: 'Message' }) };
}

it('offers /compact beside /clear, and sends it with what to keep', async () => {
  const { user, server, input } = await openChat('claude-code');
  await user.type(input, '/com');
  expect(await screen.findByRole('option', { name: /^\/compact \[what to keep\]/ })).toBeInTheDocument();
  await user.type(input, 'pact keep the API notes{Enter}');
  await waitFor(() => {
    expect(server.callsTo(MESSAGES)).toHaveLength(1);
  });
  expect(server.callsTo(MESSAGES)[0]?.body).toEqual({ body: '/compact keep the API notes' });
});

it('says when the harness takes no instructions, and why one was refused', async () => {
  const { user, server, input } = await openChat('codex');
  await user.type(input, '/com');
  const option = await screen.findByRole('option', { name: /^\/compact/ });
  expect(option).not.toHaveTextContent('what to keep');
  server.on(MESSAGES, () => apiError(422, 'compaction_not_supported', 'send /compact alone'));
  await user.type(input, 'pact keep this{Enter}');
  expect(await screen.findByText(/send \/compact alone/i)).toBeInTheDocument();
});

it('marks where the conversation was compacted, with the summary when there is one', async () => {
  const compacted = { v: 1, type: 'conversation.compacted', turnId: TURN } as const;
  const { user, stream, container } = await openChat('claude-code', [
    { v: 1, type: 'turn.started', turnId: TURN },
    {
      ...compacted,
      trigger: 'auto',
      summary: 'The **plan** so far',
      tokensBefore: 180_000,
      tokensAfter: 6_000,
    },
  ]);
  const marker = await screen.findByRole('button', { name: /Conversation compacted/ });
  expect(marker).toHaveTextContent('automatic, the context was full, 180K to 6K tokens');
  await user.click(marker);
  expect(await screen.findByText('plan')).toBeInTheDocument();
  expect(await axeViolations(container)).toEqual([]);

  stream.send({ ...compacted, trigger: 'manual', summary: null, tokensBefore: null, tokensAfter: null });
  expect(await screen.findByText(/: on request$/)).toBeInTheDocument();
});
