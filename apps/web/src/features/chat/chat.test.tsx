import type {
  Activity,
  Approval,
  MachineNetworkView,
  MachineView,
  Me,
  Message,
  Role,
  Session,
  SessionConnectorView,
  SessionSecretBindingList,
  SessionSnapshot,
  StoredSessionEvent,
  TurnCost,
} from '@yoke/contracts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axeViolations, setWindowWidth } from '@yoke/ui/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONNECTOR_IDS, connectorDetails, grantedOf, listConnectors } from '../../demo/demo-connectors.ts';
import {
  COLLEAGUE_ID,
  listed,
  machine,
  ME,
  sessions,
  sessionUsage,
  TURN_COST,
} from '../../demo/demo-data.ts';
import { harnessModels } from '../../demo/demo-models.ts';
import { listPlugins, pluginViews } from '../../demo/demo-plugins.ts';
import { ACCOUNT_IDS, demoAccountLimits, harnessAccounts, harnesses } from '../../demo/demo-settings.ts';
import { BINDING_IDS, secretBindings, secretSources } from '../../demo/demo-secrets.ts';
import { listProfiles, providerDetails, TEAM_NOTE } from '../../demo/demo-settings.ts';
import { formatDateTime } from '../../lib/format.ts';
import { apiError, deferred, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { openRow, openTab, sessionPanel } from '../../testing/session-panel.ts';
import {
  CONNECTORS,
  HARNESSES,
  LIMITS,
  MODELS,
  PROFILES,
  refreshOf,
} from '../../testing/settings-answers.ts';
import { activityOf, snapshotOf, stored } from '../../testing/snapshot.ts';
// Loaded before the first test, see `renderApp`.
import './session-page.tsx';

const now = Date.now();
const [example] = sessions(now);
if (!example) throw new Error('no example session');
const session: Session = { ...example, title: 'Fix the test', machine: machine(now) };
const path = `/api/v1/orgs/acme/sessions/${session.id}`;
const MESSAGES = `POST ${path}/messages`;

const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const TURN = uuid(1);
const ACCEPTED = { messageId: uuid(101), turnId: TURN };

const message = (seq: number, role: Message['role'], body: string): Message => ({
  id: uuid(100 + seq),
  seq,
  role,
  body,
  turnId: TURN,
  createdAt: new Date(now).toISOString(),
});
const approval: Approval = {
  id: uuid(50),
  turnId: TURN,
  source: 'gateway',
  callId: 'a',
  connector: 'github',
  tool: 'create_issue',
  arguments: { title: 'Broken' },
  status: 'pending',
  expiresAt: new Date(now + 600_000).toISOString(),
  answeredAt: null,
};
const catalogue = connectorDetails(now);
const [github, tracker, wiki] = catalogue;
if (!github || !tracker || !wiki) throw new Error('no example connectors');
const granted = grantedOf(github, new Date(now).toISOString());
const BINDINGS = 'GET /api/v1/orgs/acme/secret-bindings';
const [always, optional] = secretBindings(now);
if (!always || !optional) throw new Error('no example secrets');
const APPROVE = `POST ${path}/approvals/${approval.id}`;
const required: StoredSessionEvent = { v: 1, type: 'approval.required', turnId: TURN, approval };
const started: StoredSessionEvent = { v: 1, type: 'turn.started', turnId: TURN };
const delta = (text: string): StoredSessionEvent => ({ v: 1, type: 'message.delta', turnId: TURN, text });
const machineIs = (change: Partial<MachineView>): StoredSessionEvent => ({
  v: 1,
  type: 'machine.status',
  machine: machine(now, change),
});
/** A snapshot whose only events are the messages, unless told otherwise. */
const snapshotWith = ({
  events,
  messages = [],
  ...rest
}: Partial<SessionSnapshot> & { events?: StoredSessionEvent[] } = {}) =>
  snapshotOf(
    events ??
      messages.map((message) =>
        message.role === 'user'
          ? { v: 1, type: 'message.created', message }
          : { v: 1, type: 'message.completed', turnId: TURN, message },
      ),
    { session, ...rest },
  );

beforeEach(() => {
  localStorage.clear();
});

async function openChat({
  role = 'member',
  server = new FakeServer(),
  connectors = [granted],
  secrets = [],
  networks = [],
  ...snapshot
}: Parameters<typeof snapshotWith>[0] & {
  role?: Role;
  server?: FakeServer;
  connectors?: SessionConnectorView[];
  secrets?: SessionSecretBindingList['items'];
  networks?: MachineNetworkView[];
} = {}) {
  const me: Me = {
    ...ME,
    organizations: ME.organizations.map((organization) => ({ ...organization, role })),
  };
  const shown = snapshot.session ?? session;
  server
    .on('GET /api/v1/me', () => Response.json(me))
    .on(`GET ${path}`, () => Response.json(shown))
    .on(`GET ${path}/connectors`, () => page(connectors))
    .on(`GET ${path}/access`, () => apiError(403, 'forbidden'))
    .on(CONNECTORS, () => Response.json(listConnectors(catalogue)))
    .on(MODELS, () => page(harnessModels()))
    .on(`GET ${path}/secret-bindings`, () => page(secrets))
    .on(`GET ${path}/networks`, () => page(networks))
    .on(BINDINGS, () => page(secretBindings(now)))
    .on('GET /api/v1/orgs/acme/sessions', () => page([listed(shown)]));
  const app = renderApp(`/o/acme/sessions/${session.id}`, server);
  await screen.findByRole('heading', { level: 1, name: shown.title });
  const stream = app.streams.at(-1);
  if (!stream) throw new Error('the page opened no stream');
  stream.open();
  stream.send(snapshotWith({ ...snapshot, session: shown }));
  return {
    ...app,
    server,
    stream,
    input: screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }),
  };
}
const log = () => screen.getByRole('log', { name: 'Conversation' });

/** Wide enough for the panel to open by itself. */
const wide = () => {
  act(() => {
    setWindowWidth(1440);
  });
};
const section = async (name: string) => within(await openTab('Overview')).findByRole('region', { name });

it('opens the stream of the session, names the page and closes the stream on leaving', async () => {
  const { stream, user, container } = await openChat({
    messages: [message(1, 'user', 'Hi'), message(2, 'assistant', 'Hello')],
  });
  expect(stream.url).toBe(`${path}/events`);
  expect(document.title).toBe('Fix the test · Yoke Plane');
  expect(within(log()).getByText('Hello')).toBeInTheDocument();
  expect(await axeViolations(container)).toEqual([]);
  await user.click(screen.getByRole('link', { name: 'Back to sessions' }));
  await waitFor(() => {
    expect(stream.readyState).toBe(2);
  });
});

it('shows a session that does not exist, or belongs to someone else, as not found', async () => {
  const server = new FakeServer().on(`GET ${path}`, () => apiError(404, 'not_found'));
  const { container } = renderApp(`/o/acme/sessions/${session.id}`, server);
  expect(await screen.findByRole('heading', { name: 'Session not found' })).toBeInTheDocument();
  expect(await axeViolations(container)).toEqual([]);
});

describe('sending', () => {
  it('shows the message at once and keeps it a single one when the server confirms it', async () => {
    const answer = deferred<Response>();
    const { server, stream, user, input } = await openChat();
    server.on(MESSAGES, () => answer.promise);
    await user.type(input, 'Hello there{Enter}');
    expect(within(log()).getByText('Hello there')).toBeInTheDocument();
    expect(within(log()).getByText('Sending')).toBeInTheDocument();
    expect(input).toHaveValue('');

    answer.resolve(Response.json(ACCEPTED, { status: 202 }));
    await waitFor(() => {
      expect(within(log()).queryByText('Sending')).toBeNull();
    });
    stream.send({ v: 1, type: 'message.created', message: message(1, 'user', 'Hello there') });
    expect(within(log()).getAllByText('Hello there')).toHaveLength(1);
    expect(
      within(log()).getByText('Queued').parentElement?.querySelector('[data-state=queued]'),
    ).not.toBeNull();
    expect(server.callsTo(MESSAGES)[0]?.body).toEqual({ body: 'Hello there' });
  });

  it('starts a new line with Shift+Enter and does not send an empty message', async () => {
    const { server, user, input } = await openChat();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await user.type(input, '{Enter}');
    await user.type(input, 'one{Shift>}{Enter}{/Shift}two');
    expect(input).toHaveValue('one\ntwo');
    expect(server.callsTo(MESSAGES)).toEqual([]);
  });

  it('keeps a message that could not be sent and repeats the same request', async () => {
    const { server, user, input, container } = await openChat();
    let attempts = 0;
    server.on(MESSAGES, () => {
      attempts += 1;
      return attempts === 1
        ? apiError(503, 'internal', 'the API is restarting')
        : Response.json(ACCEPTED, { status: 202 });
    });
    await user.type(input, 'Hello{Enter}');
    expect(await screen.findByText('Not sent. The API is restarting.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(screen.queryByText(/The API is restarting/)).toBeNull();
    });
    const keys = server.callsTo(MESSAGES).map(({ headers }) => headers.get('idempotency-key'));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(within(log()).getAllByText('Hello')).toHaveLength(1);
  });

  it('refuses a message over the limit of the contract without losing it', async () => {
    const { server, user, input } = await openChat();
    fireEvent.change(input, { target: { value: 'x'.repeat(100_001) } });
    expect(await screen.findByText('100,001 of 100,000 characters')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await user.type(input, '{Enter}');
    expect(server.callsTo(MESSAGES)).toEqual([]);
    expect(input.value).toHaveLength(100_001);
  });

  it('keeps the draft of a session while other pages are open', async () => {
    const { user, input, streams } = await openChat();
    await user.type(input, 'Not finished');
    await user.click(screen.getByRole('link', { name: 'Back to sessions' }));
    await user.click(await screen.findByRole('link', { name: 'Fix the test' }));
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    streams[1]?.send(snapshotWith());
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('Not finished');
  });
});

describe('an answer', () => {
  it('grows while it streams, then is replaced and read out once', async () => {
    const { stream, container } = await openChat({ activeTurn: { id: TURN, status: 'running' } });
    stream.send(delta('Look '), delta('here'));
    expect(within(log()).getByText('Look here')).toBeInTheDocument();
    expect(container.querySelector('[data-streaming="true"]')).not.toBeNull();
    const announcer = container.querySelector('[aria-live="polite"].sr-only:not(:empty)');
    expect(announcer).toBeNull();
    expect(log()).toHaveAttribute('aria-live', 'off');

    stream.send(
      { v: 1, type: 'message.completed', turnId: TURN, message: message(2, 'assistant', 'Look **here**.') },
      { v: 1, type: 'turn.completed', turnId: TURN, denied: [] },
    );
    expect(within(log()).getByText('here').tagName).toBe('STRONG');
    expect(container.querySelector('[data-streaming="true"]')).toBeNull();
    expect(screen.queryByText('Working')).toBeNull();
    expect(screen.getByText('Look **here**.')).toHaveAttribute('aria-live', 'polite');
  });

  it('renders Markdown and code, but no HTML, script links or remote pictures', async () => {
    const body = [
      '```ts',
      'const a = 1;',
      '```',
      '<img src=x onerror=alert(1)>',
      '[bad](javascript:alert(1)) [good](https://example.test/)',
      '![chart](https://tracker.test/pixel.png)',
    ]
      .join('\n\n')
      .replace('```ts\n\nconst a = 1;\n\n```', '```ts\nconst a = 1;\n```');
    const { container } = await openChat({ messages: [message(1, 'assistant', body)] });
    expect(screen.getByRole('group', { name: 'ts' })).toHaveTextContent('const a = 1;');
    expect(screen.getByRole('button', { name: 'Copy ts' })).toBeInTheDocument();
    expect(log().querySelector('img')).toBeNull();
    expect(within(log()).getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(screen.getByText('bad').getAttribute('href') ?? '').not.toContain('javascript');
    expect(screen.getByRole('link', { name: 'good' })).toHaveAttribute('rel', 'noreferrer noopener');
    expect(screen.getByRole('link', { name: 'Image: chart' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('a message', () => {
  const sentWith = (body: string) => openChat({ messages: [message(1, 'user', body)] });

  it('of a person shows its Markdown, with the line breaks they typed', async () => {
    const { container } = await sentWith(
      'Run `npm test` in\n**both** apps:\n\n- web\n- api\n\n```sh\nnpm test\n```',
    );
    const text = within(log()).getByText(/^Run/);
    expect(text.querySelector('br')).not.toBeNull();
    expect(within(text).getByText('npm test').tagName).toBe('CODE');
    expect(within(text).getByText('both').tagName).toBe('STRONG');
    expect(within(log()).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('group', { name: 'sh' })).toHaveTextContent('npm test');
    expect(screen.getByRole('button', { name: 'Copy sh' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('of a person has no HTML, pictures or links to anything but the web and mail', async () => {
    const html = '<div onclick="alert(1)">\n  <b>raw</b>\n</div>';
    const links = [
      '[script](javascript:alert(1))',
      '[data](data:text/html,x)',
      '[app](/o/acme/settings)',
      '[file](file:///etc/passwd)',
      '[chat](xmpp:a@example.test)',
      '[web](https://example.test/)',
      '[mail](mailto:a@example.test)',
      '![pixel](https://tracker.test/p.png)',
    ];
    await sentWith(`${html}\n\n${links.join(' ')}`);
    // As it was typed, also its indentation.
    expect(within(log()).getByText(/onclick/).textContent).toBe(html);
    expect(log().querySelector('b, img, [onclick]')).toBeNull();
    const shown = within(log()).getAllByRole('link');
    expect(shown.map((link) => link.getAttribute('href'))).toEqual([
      'https://example.test/',
      'mailto:a@example.test',
      'https://tracker.test/p.png',
    ]);
    for (const link of shown) expect(link).toHaveAttribute('rel', 'noreferrer noopener');
    expect(within(log()).getByText('script')).toBeInTheDocument();
  });

  it('can be copied as it was written, whoever wrote it', async () => {
    const { user, stream } = await openChat({
      events: [
        { v: 1, type: 'message.created', message: message(1, 'user', 'Say **hi**') },
        started,
        { v: 1, type: 'message.completed', turnId: TURN, message: message(2, 'assistant', '# Hi') },
        {
          ...{ v: 1, type: 'tool.requested', turnId: TURN, callId: 'a' },
          ...{ connector: 'shell', tool: 'run', arguments: {} },
        },
        { v: 1, type: 'message.completed', turnId: TURN, message: message(3, 'assistant', '_there_') },
      ],
    });
    const [question, answer, ...others] = screen.getAllByRole('button', { name: 'Copy message' });
    expect(others).toEqual([]);
    if (!question || !answer) throw new Error('a message cannot be copied');
    await user.click(question);
    expect(await navigator.clipboard.readText()).toBe('Say **hi**');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    answer.focus();
    await user.keyboard('{Enter}');
    expect(await navigator.clipboard.readText()).toBe('# Hi\n\n_there_');
    // One that still grows is not the message yet.
    stream.send(delta('More'));
    expect(screen.getAllByRole('button', { name: 'Copy message' })).toEqual([question]);
  });
});

it('shows tool calls with their state, arguments and result', async () => {
  const { stream, user, container } = await openChat({ activeTurn: { id: TURN, status: 'running' } });
  const call = { connector: 'shell', tool: 'run', arguments: { command: 'npm test' } };
  stream.send(
    { v: 1, type: 'tool.requested', turnId: TURN, callId: 'a', ...call },
    { v: 1, type: 'tool.requested', turnId: TURN, callId: 'b', ...call },
    {
      v: 1,
      type: 'connector.denied',
      turnId: TURN,
      connector: 'github',
      tool: 'push',
      reason: 'Not allowed.',
    },
  );
  const card = (state: string) => screen.findByRole('button', { name: new RegExp(`run.*${state}`) });
  expect(screen.getAllByRole('button', { name: /run.*Running/ })).toHaveLength(2);
  expect(screen.getByText(/Blocked:/)).toHaveTextContent('Not allowed.');
  stream.send(
    { v: 1, type: 'tool.completed', turnId: TURN, callId: 'a', ok: true, text: '12 passed' },
    { v: 1, type: 'tool.completed', turnId: TURN, callId: 'b', ok: false, error: 'exit code 1' },
  );
  await user.click(await card('Done'));
  expect(screen.getByText('"npm test"')).toBeInTheDocument();
  expect(screen.getByText('12 passed')).toBeInTheDocument();
  await user.click(await card('Failed'));
  expect(screen.getByText('exit code 1')).toBeInTheDocument();
  expect(await axeViolations(container)).toEqual([]);
});

describe('approvals', () => {
  it('asks about a built-in tool with the name of the harness', async () => {
    const { stream } = await openChat({ activeTurn: { id: TURN, status: 'running' } });
    stream.send({
      ...required,
      approval: { ...approval, source: 'harness', connector: 'claude-code', tool: 'Bash' },
    });
    expect(screen.getByRole('group', { name: 'Allow Claude Code to use Bash?' })).toBeVisible();
  });

  it.each([
    ['Allow', 'allow'],
    ['Deny', 'deny'],
  ])('%s is sent once and takes the focus back', async (name, decision) => {
    const answer = deferred<Response>();
    const { server, stream, user, container } = await openChat({
      activeTurn: { id: TURN, status: 'running' },
    });
    server.on(APPROVE, () => answer.promise);
    stream.send(required);
    const card = screen.getByRole('group', { name: /Allow create_issue on GitHub/ });
    // Nothing was being typed, so the question gets the focus.
    expect(card).toHaveFocus();
    expect(screen.getByText('Waiting for an approval')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);

    const button = within(card).getByRole('button', { name });
    await user.click(button);
    await user.click(button);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(within(card).getByRole('button', { name: name === 'Allow' ? 'Deny' : 'Allow' })).toBeDisabled();
    answer.resolve(Response.json({ ...approval, status: 'allowed' }));
    stream.send({
      v: 1,
      type: 'approval.resolved',
      turnId: TURN,
      approval: { ...approval, status: decision === 'allow' ? 'allowed' : 'denied' },
    });
    expect(await screen.findByText(decision === 'allow' ? 'Allowed' : 'Denied')).toBeInTheDocument();
    expect(server.callsTo(APPROVE).map(({ body }) => body)).toEqual([{ decision }]);
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus();
    });
  });

  it.each([
    ['Allow this tool for this session', 'session'],
    ['Always allow this tool', 'always'],
  ])('%s is offered for tools of connectors', async (name, remember) => {
    const { server, stream, user, container } = await openChat({
      activeTurn: { id: TURN, status: 'running' },
    });
    server.on(APPROVE, () => Response.json({ ...approval, status: 'allowed' }));
    stream.send({ ...required, approval: { ...approval, rememberable: true } });
    const card = screen.getByRole('group', { name: /Allow create_issue on GitHub/ });
    expect(await axeViolations(container)).toEqual([]);
    await user.click(within(card).getByRole('button', { name }));
    expect(within(card).getByRole('button', { name: 'Allow' })).toBeDisabled();
    await waitFor(() => {
      expect(server.callsTo(APPROVE).map(({ body }) => body)).toEqual([{ decision: 'allow', remember }]);
    });
  });

  it('are for one call where the answer cannot be remembered', async () => {
    const { stream } = await openChat({ activeTurn: { id: TURN, status: 'running' } });
    stream.send(required);
    const card = screen.getByRole('group', { name: /Allow create_issue on GitHub/ });
    expect(within(card).getAllByRole('button', { name: /llow|Deny/ })).toHaveLength(2);
  });

  it('do not take the focus from someone who is writing', async () => {
    const { stream, user, input } = await openChat();
    await user.type(input, 'I was just');
    stream.send(started, required);
    expect(input).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Review' }));
    expect(screen.getByRole('group', { name: /Allow create_issue/ })).toHaveFocus();
  });

  it('can be answered again when the answer did not arrive', async () => {
    const { server, stream, user } = await openChat();
    server.on(APPROVE, () => apiError(409, 'approval_not_pending', 'It has expired.'));
    stream.send(started, required);
    await user.click(screen.getByRole('button', { name: 'Allow' }));
    expect(await screen.findByText('This request was already answered or has expired')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });
});

describe('a tool of a connector', () => {
  const CONNECTORS_OF = `PUT ${path}/connectors`;
  const call = {
    connector: 'yoke',
    tool: 'github__create_issue',
    arguments: { title: 'Broken', labels: ['a'] },
  };
  const asked: Approval = { ...approval, callId: 'gateway-1', arguments: call.arguments };
  const reported: StoredSessionEvent = {
    v: 1,
    type: 'tool.requested',
    turnId: TURN,
    callId: 'toolu_1',
    ...call,
  };
  const asks: StoredSessionEvent = { ...required, approval: asked };

  it.each([
    ['after', [reported, asks]],
    ['before', [asks, reported]],
  ] as const)('is one card with the question, which came %s the report', async (_name, events) => {
    const { stream, container } = await openChat({ activeTurn: { id: TURN, status: 'running' } });
    stream.send(started, ...events);
    const card = await screen.findByRole('group', { name: 'Allow create_issue on GitHub?' });
    expect(card).toHaveTextContent('"Broken"');
    expect(card).toHaveTextContent('Only you can answer');
    expect(within(log()).queryByRole('button', { name: /GitHub/ })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    stream.send(
      { v: 1, type: 'approval.resolved', turnId: TURN, approval: { ...asked, status: 'allowed' } },
      { v: 1, type: 'tool.completed', turnId: TURN, callId: 'toolu_1', ok: true, text: 'opened' },
    );
    expect(screen.getAllByText('create_issue')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /GitHub ?\/ ?create_issue.*Allowed.*Done/ })).toBeVisible();
  });

  it('keeps its raw name when the connector is unknown or the name was cut', async () => {
    wide();
    const { stream } = await openChat({ activeTurn: { id: TURN, status: 'running' } });
    await within(await openRow('Connectors')).findByRole('checkbox', { name: 'GitHub' });
    stream.send(
      started,
      { ...reported, tool: 'elsewhere__push' },
      { ...reported, callId: 'b', tool: 'github__a_very_long_name_that_was_cut_0123abcd' },
    );
    expect(screen.getByRole('button', { name: /yoke ?\/ ?elsewhere__push/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /yoke ?\/ ?github__a_very_long.*_0123abcd/ })).toBeVisible();
  });

  it('says in words why it was refused', async () => {
    const { stream, container } = await openChat({ activeTurn: { id: TURN, status: 'running' } });
    const denied = {
      v: 1,
      type: 'connector.denied',
      turnId: TURN,
      connector: 'github',
      tool: 'force_push',
    } as const;
    stream.send(
      started,
      { ...denied, code: 'policy_locked', reason: 'the policy does not allow this tool' },
      { ...denied, code: 'upstream_error', reason: 'the connector cannot be reached' },
    );
    expect(await screen.findByText(/An administrator denied this tool/)).toHaveTextContent(
      'Blocked: GitHub / force_push. An administrator denied this tool and locked the rule.',
    );
    expect(screen.getByText(/The connector cannot be reached\./)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it.each([
    ['its owner', {}, 1],
    ['somebody else', { role: 'admin' as const, session: { ...session, ownerUserId: COLLEAGUE_ID } }, 0],
  ])('leads %s to the sign-in when one is needed', async (_name, options, links) => {
    const { server, stream, container } = await openChat({
      ...options,
      activeTurn: { id: TURN, status: 'running' },
    });
    // The names of the connectors come from the catalogue.
    await waitFor(() => {
      expect(server.callsTo(CONNECTORS)).not.toEqual([]);
    });
    stream.send(started, {
      v: 1,
      type: 'connector.denied',
      turnId: TURN,
      connector: 'crm',
      tool: 'search_customers',
      code: 'sign_in_required',
      reason: 'the sign-in has ended',
    });
    expect(await screen.findByText(/A sign-in to the connector is needed/)).toHaveTextContent(
      'Blocked: Customer database / search_customers.',
    );
    const found = screen.queryAllByRole('link', { name: 'Open Customer database' });
    expect(found.map((link) => link.getAttribute('href'))).toEqual(
      Array(links).fill(`/o/acme/settings/connectors/${CONNECTOR_IDS.crm}`),
    );
    expect(await axeViolations(container)).toEqual([]);
  });

  it('can be added and taken away by the owner while the session runs', async () => {
    wide();
    const { server, user } = await openChat();
    let fail = true;
    server.on(CONNECTORS_OF, ({ body }) => {
      if (fail) return apiError(409, 'conflict', 'a session cannot have two connectors with this name');
      const { connectorIds } = body as { connectorIds: string[] };
      return page(
        catalogue
          .filter(({ id }) => connectorIds.includes(id))
          .map((connector) => grantedOf(connector, new Date(now).toISOString())),
      );
    });
    const panel = await openRow('Connectors');
    expect(await within(panel).findByRole('checkbox', { name: 'GitHub' })).toBeChecked();
    expect(within(panel).getByText(/applies from the next tool call/)).toBeInTheDocument();
    expect(within(panel).getByRole('checkbox', { name: 'Issue tracker' })).toBeDisabled();
    expect(within(panel).getByRole('link', { name: 'Add a credential for Issue tracker' })).toHaveAttribute(
      'href',
      `/o/acme/settings/connectors/${CONNECTOR_IDS.tracker}`,
    );
    expect(await axeViolations(panel)).toEqual([]);

    await user.click(within(panel).getByRole('checkbox', { name: 'Team wiki' }));
    expect(await within(panel).findByText(/two connectors with this name/)).toBeInTheDocument();
    fail = false;
    await user.click(within(panel).getByRole('checkbox', { name: 'Team wiki' }));
    await waitFor(() => {
      expect(within(panel).getByRole('checkbox', { name: 'Team wiki' })).toBeChecked();
    });
    await user.click(within(panel).getByRole('checkbox', { name: 'GitHub' }));
    await waitFor(() => {
      expect(within(panel).getByRole('checkbox', { name: 'GitHub' })).not.toBeChecked();
    });
    expect(server.callsTo(CONNECTORS_OF).map(({ body }) => body)).toEqual([
      { connectorIds: [CONNECTOR_IDS.github, CONNECTOR_IDS.wiki] },
      { connectorIds: [CONNECTOR_IDS.github, CONNECTOR_IDS.wiki] },
      { connectorIds: [CONNECTOR_IDS.wiki] },
    ]);
  });

  it.each([
    ['a viewer', { role: 'viewer' as const }],
    ['somebody else', { role: 'admin' as const, session: { ...session, ownerUserId: COLLEAGUE_ID } }],
    ['the owner of an archived session', { session: { ...session, status: 'archived' as const } }],
  ])('is only listed for %s', async (_name, options) => {
    wide();
    const { server } = await openChat({
      ...options,
      connectors: [{ ...granted, needsCredential: true }],
    });
    const panel = await openRow('Connectors');
    expect(panel).toHaveTextContent('GitHub');
    expect(panel).toHaveTextContent('without a credential');
    expect(within(panel).queryByRole('checkbox')).toBeNull();
    expect(await axeViolations(panel)).toEqual([]);
    if ('role' in options && options.role === 'viewer') expect(server.callsTo(CONNECTORS)).toEqual([]);
  });

  it('that a plugin needs is locked, says why, and goes with the plugin', async () => {
    wide();
    const board = catalogue.find(({ plugin }) => plugin !== null);
    const [delivery, notes] = pluginViews(now);
    if (!board || !delivery || !notes) throw new Error('no examples');
    const grantedAt = new Date(now).toISOString();
    const ofPlugin = { ...grantedOf(board, grantedAt), needsCredential: true };
    const held = [delivery, notes].map((plugin) => ({ ...plugin, grantedAt, withoutConnectors: false }));
    const server = new FakeServer();
    server.on(CONNECTORS_OF, () => page([ofPlugin]));
    server.on(`GET ${path}/plugins`, () => page(held));
    server.on(`PUT ${path}/plugins`, () => page(held.slice(1)));
    const { user } = await openChat({ server, connectors: [granted, ofPlugin] });
    const panel = await openRow('Connectors');
    const list = await within(panel).findByRole('list', { name: 'MCP servers of plugins' });
    // Also the program that the plugin starts on the machine.
    expect(await within(list).findByRole('checkbox', { name: 'tickets' })).toBeChecked();
    const box = within(list).getByRole('checkbox', { name: 'Delivery board' });
    expect(box).toHaveAttribute('aria-disabled', 'true');
    expect(box).toHaveAccessibleDescription(/without a credential\..*cannot be taken away by itself/);
    expect(list).toHaveTextContent('Required by delivery');
    expect(await axeViolations(panel)).toEqual([]);
    await user.click(box);
    expect(box).toBeChecked();
    expect(server.callsTo(CONNECTORS_OF)).toEqual([]);
    // A change of something else names it along, or it would be refused.
    await user.click(within(panel).getByRole('checkbox', { name: 'GitHub' }));
    await waitFor(() => {
      expect(server.callsTo(CONNECTORS_OF).map(({ body }) => body)).toEqual([{ connectorIds: [board.id] }]);
    });
    const [remove] = within(panel).getAllByRole('button', { name: 'Remove the plugin delivery' });
    if (!remove) throw new Error('no button');
    await user.click(remove);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(server.callsTo(`PUT ${path}/plugins`).map(({ body }) => body)).toEqual([
        { pluginIds: [notes.id] },
      ]);
    });
  });

  it('of a plugin is missing when an API token gave the plugin, and the details say why', async () => {
    wide();
    const [delivery] = pluginViews(now);
    if (!delivery) throw new Error('no example plugin');
    const grantedAt = new Date(now).toISOString();
    const server = new FakeServer();
    server.on('GET /api/v1/orgs/acme/plugins', () => Response.json(listPlugins([delivery])));
    server.on(`GET ${path}/plugins`, () => page([{ ...delivery, grantedAt, withoutConnectors: true }]));
    await openChat({ server });
    const panel = await openRow('Plugins');
    expect(await within(panel).findByText('Without the connectors of delivery')).toBeInTheDocument();
    expect(panel).toHaveTextContent('take the plugin out and choose it again');
    expect(await axeViolations(panel)).toEqual([]);
  });

  it('leads the owner straight to settings from an empty Connectors row', async () => {
    wide();
    const server = new FakeServer();
    const { queryClient } = await openChat({ server, connectors: [] });
    server.on(CONNECTORS, () => page([]));
    await act(() => queryClient.resetQueries());
    expect(
      await within(await openRow('Connectors')).findByRole('link', { name: 'Open connectors' }),
    ).toHaveAttribute('href', '/o/acme/settings/connectors');
  });

  it('says so when the list cannot be loaded', async () => {
    wide();
    const { server, queryClient } = await openChat({ connectors: [] });
    server.on(`GET ${path}/connectors`, () => apiError(500, 'internal', 'The database is resting.'));
    await act(() =>
      queryClient.resetQueries({ queryKey: ['org', 'acme', 'session', session.id, 'connectors'] }),
    );
    expect(await openRow('Connectors')).toHaveTextContent('The database is resting.');
    expect(await screen.findByText('The database is resting.')).toBeInTheDocument();
  });
});

describe('the private networks of a machine', () => {
  const office: MachineNetworkView = {
    sourceId: uuid(70),
    name: 'Office network',
    state: 'connected',
    problem: null,
    required: false,
    address: '10.70.0.10',
    routes: ['10.20.0.0/16'],
    changedAt: new Date(now).toISOString(),
  };

  it('are shown with their routes', async () => {
    wide();
    await openChat({ networks: [office] });
    const panel = await openRow('Private networks');
    expect(panel).toHaveTextContent('Office networkConnectedRoutes 10.20.0.0/16, as 10.70.0.10');
    expect(within(panel).queryByRole('button')).toBeNull();
  });

  it('say why the machine is not in one, and can be tried again', async () => {
    wide();
    const failed = {
      ...office,
      state: 'failed' as const,
      problem: 'its server did not answer',
      address: null,
    };
    const { server, user } = await openChat({
      networks: [failed, { ...failed, sourceId: TURN, required: true }],
    });
    const panel = await openRow('Private networks');
    expect(panel).toHaveTextContent('Its server did not answer. The session goes on without it.');
    expect(panel).toHaveTextContent('Turns do not start without it.');
    const JOIN = `POST ${path}/networks/join`;
    server.on(JOIN, () => page([{ ...office, state: 'joining' }]));
    await user.click(within(panel).getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(server.callsTo(JOIN)).toHaveLength(1);
    });
  });
});

describe('the secrets of a session', () => {
  const PUT = `PUT ${path}/secret-bindings`;
  const given = { ...always, chosen: false };

  it('are listed by name, and the owner chooses the optional ones for the next turn', async () => {
    wide();
    const { server, user } = await openChat({ secrets: [given] });
    const panel = await openRow('Connections');
    const every = within(panel).getByRole('list', { name: 'Given to every session here' });
    expect(every).toHaveTextContent('DEPLOY_TOKENFrom Deploy token');
    expect(within(every).getByRole('checkbox', { name: /^DEPLOY_TOKEN/ })).toBeChecked();
    expect(panel).toHaveTextContent(/read anew for every turn/);
    const database = await within(panel).findByRole('checkbox', { name: /^PGPASSWORD, PGUSER from/ });
    expect(database).not.toBeChecked();
    // Its source is disabled, so there is nothing to get.
    expect(within(panel).getByRole('checkbox', { name: /^REGISTRY_KEY/ })).toBeDisabled();
    expect(server.callsTo(BINDINGS)[0]?.query.get('projectId')).toBe(session.projectId);
    expect(await axeViolations(panel)).toEqual([]);

    server.on(PUT, () => apiError(409, 'conflict', 'the secret sources "A" and "B" both set PGUSER'));
    await user.click(database);
    expect(await within(panel).findByRole('alert')).toHaveTextContent('both set PGUSER.');
    server.on(PUT, () => page([given, { ...optional, chosen: true }]));
    await user.click(database);
    await waitFor(() => {
      expect(database).toBeChecked();
    });
    expect(server.callsTo(PUT).at(-1)?.body).toEqual({
      bindingIds: [BINDING_IDS.database],
      leftOutBindingIds: [],
    });
    server.on(PUT, () => page([given]));
    await user.click(database);
    await waitFor(() => {
      expect(database).not.toBeChecked();
    });
    expect(server.callsTo(PUT).at(-1)?.body).toEqual({ bindingIds: [], leftOutBindingIds: [] });
  });

  it('say where they are on the machine, with the token of the GitHub connection', async () => {
    wide();
    const list = {
      ...{ items: [given], leftOut: [], availability: 'machine', outdatedMachine: false, nextCursor: null },
      githubToken: { state: 'given', account: 'ada', auth: 'app' },
    };
    const server = new FakeServer();
    const { user } = await openChat({ server, secrets: [given] });
    server.on(PUT, ({ body }) =>
      Response.json({
        ...list,
        outdatedMachine: true,
        githubToken: {
          ...list.githubToken,
          state: (body as { githubToken: boolean }).githubToken ? 'given' : 'off',
        },
      }),
    );
    const panel = await openRow('Connections');
    expect(within(panel).queryByRole('checkbox', { name: /GITHUB_TOKEN/ })).toBeNull();
    // Any change brings the new list.
    await user.click(await within(panel).findByRole('checkbox', { name: /^PGPASSWORD, PGUSER from/ }));
    const token = await within(panel).findByRole('checkbox', {
      name: 'GITHUB_TOKEN, GH_TOKEN from the GitHub connection',
    });
    expect(token).not.toBeChecked();
    expect(token).toHaveAccessibleDescription('From the account ada, left out of this session');
    expect(panel).toHaveTextContent(/Values are on the whole machine/);
    expect(panel).toHaveTextContent(/A change is on the machine within seconds/);
    expect(panel).toHaveTextContent(/This machine gets them only in turns/);
    await user.click(token);
    await waitFor(() => {
      expect(token).toBeChecked();
    });
    expect(server.callsTo(PUT).at(-1)?.body).toEqual({ bindingIds: [], githubToken: true });
    expect(await axeViolations(panel)).toEqual([]);
  });

  it('that every session has can be left out of this one, and given again', async () => {
    wide();
    const needed = { ...given, id: uuid(71), source: { ...given.source, id: uuid(72), required: true } };
    const { server, user } = await openChat({ secrets: [given, needed] });
    const panel = await openRow('Connections');
    const every = within(panel).getByRole('list', { name: 'Given to every session here' });
    const boxes = within(every).getAllByRole<HTMLButtonElement>('checkbox', { name: /^DEPLOY_TOKEN/ });
    const fixed = boxes.find(({ disabled }) => disabled);
    const own = boxes.find(({ disabled }) => !disabled);
    if (!own || !fixed) throw new Error('not both are there');
    expect(fixed).toHaveAccessibleDescription(/needed by every session here/);
    server.on(PUT, () => Response.json({ items: [needed], leftOut: [always], nextCursor: null }));
    await user.click(own);
    await waitFor(() => {
      expect(own).not.toBeChecked();
    });
    expect(server.callsTo(PUT).at(-1)?.body).toEqual({ bindingIds: [], leftOutBindingIds: [always.id] });
    expect(own).toBeEnabled();
    server.on(PUT, () => page([given, needed]));
    await user.click(own);
    await waitFor(() => {
      expect(own).toBeChecked();
    });
    expect(server.callsTo(PUT).at(-1)?.body).toEqual({ bindingIds: [], leftOutBindingIds: [] });
  });

  describe('when one does not work', () => {
    const problem = { code: 'sign_in_required' as const, reason: 'its AWS sign-in has expired' };
    const signIn = { status: 'ended' as const, endsAt: null, own: true };
    const broken = {
      ...given,
      source: { ...given.source, problem: { ...problem, since: new Date(now).toISOString() }, signIn },
    };
    const resource = { kind: 'connection' as const, id: always.source.id, name: 'Deploy token' };
    const changed = { v: 1, type: 'resource.changed', turnId: TURN, resource } as const;
    const line = 'Started without the connection Deploy token: its AWS sign-in has expired.';

    it('say so once before the answer, and who can helps in place', async () => {
      const SIGN_IN = `/api/v1/orgs/acme/secret-sources/${always.source.id}`;
      const { server, stream, user, container } = await openChat({ role: 'admin', secrets: [given] });
      server.on(`GET ${path}/secret-bindings`, () => page([broken]));
      stream.send(started, { ...changed, problem });
      const note = await within(log()).findByText(line, { exact: false });
      const portal = secretSources(now).find(({ config }) => config.kind === 'aws_sso');
      if (!portal?.signIn) throw new Error('no example portal');
      const code = { userCode: 'ABCD-EFGH', verificationUri: 'https://device.example.test/' };
      const signedIn = { ...portal, id: always.source.id };
      const pending = {
        ...signedIn,
        signIn: { ...portal.signIn, ...code, status: 'pending', pollSeconds: 1 },
      };
      let checked: object = pending;
      server
        .on(`GET ${SIGN_IN}`, () => Response.json(pending))
        .on(`POST ${SIGN_IN}/aws-sign-in`, () => Response.json(pending, { status: 201 }))
        .on(`POST ${SIGN_IN}/aws-sign-in/check`, () => Response.json(checked));
      await user.click(await within(note).findByRole('button', { name: 'Sign in again' }));
      const dialog = await screen.findByRole('dialog', { name: 'Sign in to AWS again' });
      expect(await within(dialog).findByText('ABCD-EFGH')).toBeInTheDocument();
      expect(await axeViolations(dialog)).toEqual([]);
      checked = signedIn;
      server.on(`GET ${SIGN_IN}`, () => Response.json(signedIn));
      server.on(`GET ${path}/secret-bindings`, () => page([given]));
      expect(
        await screen.findByText('You are signed in to AWS', undefined, { timeout: 4_000 }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();

      // It is history once it works.
      await waitFor(() => {
        expect(within(note).queryByRole('button')).toBeNull();
      });
      stream.send({ ...changed, problem: null });
      expect(await within(log()).findByText('The connection Deploy token works again.')).toBeInTheDocument();
      expect(await axeViolations(container)).toEqual([]);
    });

    it('send others to an administrator', async () => {
      const { stream } = await openChat({ secrets: [broken] });
      stream.send(started, { ...changed, problem });
      const note = await within(log()).findByText(line, { exact: false });
      await waitFor(() => {
        expect(note).toHaveTextContent(/Ask an administrator to look at it\.$/);
      });
      expect(within(note).queryByRole('button')).toBeNull();
      expect(within(note).queryByRole('link')).toBeNull();
    });

    it('are marked in the panel, with the reason', async () => {
      wide();
      const { user } = await openChat({ role: 'admin', secrets: [broken] });
      const reason = 'connection “Deploy token” does not work: its AWS sign-in has expired';
      const toggle = screen.getByRole('button', { name: 'Session panel' });
      await waitFor(() => {
        expect(toggle).toHaveAccessibleDescription(`Overview: ${reason}`);
      });
      const panel = await openRow('Connections');
      expect(panel).toHaveTextContent('From Deploy token, its AWS sign-in has expired');
      expect(within(panel).getByRole('button', { name: 'Sign in again' })).toBeVisible();
      await user.click(screen.getByRole('button', { name: /^Connections/ }));
      expect(screen.getByRole('button', { name: /^Connections.*does not work/ })).toBeVisible();
    });

    it.each([
      ['connector', 'Started without the connector Tickets: its sign-in has expired.', 'Open connector'],
      ['skill', 'Started without the skill Tickets: its sign-in has expired.', 'Open skill'],
      ['plugin', 'Started without the plugin Tickets: its sign-in has expired.', 'Open plugin'],
      [
        'git_account',
        'Started without the git account for Tickets: its sign-in has expired.',
        'Git accounts',
      ],
    ] as const)('says the same of a %s', async (kind, text, link) => {
      const { stream } = await openChat();
      stream.send(started, {
        ...changed,
        resource: { kind, id: uuid(73), name: 'Tickets' },
        problem: { code: 'sign_in_required', reason: 'its sign-in has expired' },
      });
      const note = await within(log()).findByText(text, { exact: false });
      expect(within(note).getByRole('link', { name: link })).toBeInTheDocument();
    });
  });

  it('are only listed for somebody else', async () => {
    wide();
    const { server } = await openChat({ role: 'viewer', secrets: [{ ...optional, chosen: true }] });
    const panel = await openRow('Connections');
    expect(within(panel).getByRole('list', { name: 'Chosen for this session' })).toHaveTextContent('PGUSER');
    expect(within(panel).queryByRole('checkbox')).toBeNull();
    expect(server.callsTo(BINDINGS)).toEqual([]);
    expect(await axeViolations(panel)).toEqual([]);
  });

  it('are named when one stopped a turn before the agent started', async () => {
    const error = 'The connection "Production database" cannot be used: Vault refused the credential.';
    const { stream } = await openChat({ messages: [message(1, 'user', 'Hi')] });
    stream.send(started, { v: 1, type: 'turn.failed', turnId: TURN, error });
    const alert = (await screen.findByText('A connection that this session needs does not work')).closest(
      '[role=alert]',
    );
    expect(alert).toHaveTextContent(/“Production database”: Vault refused the credential\. So the agent/);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});

describe('without permission', () => {
  it.each([
    ['a viewer', { role: 'viewer' as const }, /Viewers cannot send messages/, /Viewers cannot approve/],
    [
      'an admin in the session of a colleague',
      { role: 'admin' as const, session: { ...session, ownerUserId: COLLEAGUE_ID } },
      /Only its owner can send messages/,
      /Only the owner of this session can answer/,
    ],
  ])('%s can read, but not write, answer, stop or end', async (_name, options, noMessages, noAnswer) => {
    const { input, container } = await openChat({
      ...options,
      messages: [message(1, 'user', 'Hi')],
      pendingApprovals: [approval],
      activeTurn: { id: TURN, status: 'awaiting_approval' },
    });
    expect(input).toBeDisabled();
    expect(input).toHaveAccessibleDescription(noMessages);
    expect(screen.getByText(noAnswer)).toBeInTheDocument();
    for (const name of ['Allow', 'Deny', 'Review', 'Stop', 'Rename']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(await axeViolations(container)).toEqual([]);
  });

  it('nobody can write in an archived session', async () => {
    const { input } = await openChat({ session: { ...session, status: 'archived' } });
    expect(input).toBeDisabled();
    expect(input).toHaveAccessibleDescription(/archived. Reopen it to continue/);
  });
});

describe('turns', () => {
  it('can be stopped', async () => {
    const { server, stream, user } = await openChat({ activeTurn: { id: TURN, status: 'running' } });
    server.on(`POST ${path}/turns/${TURN}/interrupt`, () => new Response(null, { status: 202 }));
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(server.callsTo(`POST ${path}/turns/${TURN}/interrupt`)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Stop' })).toHaveAttribute('aria-busy', 'true');
    stream.send({ v: 1, type: 'turn.interrupted', turnId: TURN });
    expect(screen.getByText('This turn was stopped.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
  });

  it.each([
    ['user', /^This turn was stopped\.$/],
    ['machine_expired', /stopped by the platform\. The machine reached its time limit/],
    ['user_ended', /stopped by the platform\. The session was ended/],
  ] as const)('say why they were stopped: %s', async (reason, text) => {
    const { stream } = await openChat({ activeTurn: { id: TURN, status: 'running' } });
    stream.send({ v: 1, type: 'turn.interrupted', turnId: TURN, reason });
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('do not ask for a message again that was answered before the machine ended', async () => {
    const { stream } = await openChat({ activeTurn: { id: TURN, status: 'running' } });
    const ended = { v: 1, type: 'turn.interrupted', turnId: TURN, reason: 'machine_expired' } as const;
    stream.send({ ...ended, backgroundOnly: true });
    const text = 'The machine reached its time limit. What the agent had left running ended with it.';
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/Send the message again/)).toBeNull();
  });

  it('that failed can be retried with the last message', async () => {
    const { server, stream, user, container } = await openChat({
      messages: [message(1, 'user', 'Run the tests')],
      activeTurn: { id: TURN, status: 'running' },
    });
    server.on(MESSAGES, () => Response.json({ messageId: uuid(120), turnId: uuid(2) }, { status: 202 }));
    stream.send({ v: 1, type: 'turn.failed', turnId: TURN, error: 'The registry is down' });
    expect(screen.getByRole('alert')).toHaveTextContent('The registry is down');
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(server.callsTo(MESSAGES)[0]?.body).toEqual({ body: 'Run the tests' });
    });
    expect(within(log()).getAllByText('Run the tests')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('have a light over their status, until they wait for a person or are over', async () => {
    const { stream } = await openChat({ activeTurn: { id: TURN, status: 'queued' } });
    const lit = () =>
      [...log().querySelectorAll('.status-text-light')].map(
        ({ parentElement }) => parentElement?.textContent,
      );
    expect(lit()).toEqual(['Queued']);
    stream.send(started, {
      ...{ v: 1, type: 'tool.requested', turnId: TURN, callId: 'a' },
      ...{ connector: 'shell', tool: 'run', arguments: {} },
    });
    expect(lit()).toEqual(['Running', 'Working']);
    expect(within(log()).getByText('Working').closest('[role=status]')).toHaveTextContent(/^Working$/);
    stream.send({ v: 1, type: 'tool.completed', turnId: TURN, callId: 'a', ok: true, text: '' }, required);
    expect(screen.getByText('Waiting for an approval')).toBeInTheDocument();
    expect(lit()).toEqual([]);
  });

  it('say that they wait for the machine', async () => {
    const { stream } = await openChat({
      session: { ...session, machine: null },
      activeTurn: { id: TURN, status: 'queued' },
    });
    stream.send(machineIs({ status: 'provisioning' }));
    expect(screen.getByText('Waiting for the machine')).toBeInTheDocument();
    expect(
      screen.getByText('Creating the machine…').closest('p')?.querySelector('[data-state=starting]'),
    ).not.toBeNull();
  });
});

it('shows after a reload what was shown before it', async () => {
  const call = { callId: 'a', connector: 'github', tool: 'create_issue', arguments: { title: 'Broken' } };
  const { server, user, container } = await openChat({
    events: [
      { v: 1, type: 'message.created', message: message(1, 'user', 'Open an issue') },
      started,
      delta('I will.'),
      { v: 1, type: 'tool.requested', turnId: TURN, ...call },
      required,
      { v: 1, type: 'approval.resolved', turnId: TURN, approval: { ...approval, status: 'denied' } },
      { v: 1, type: 'tool.completed', turnId: TURN, callId: 'a', ok: false, error: 'declined by user' },
      { v: 1, type: 'turn.failed', turnId: TURN, error: 'runtime_lost' },
      machineIs({ status: 'destroyed', failure: 'runtime_lost' }),
    ],
  });
  expect(within(log()).getByText('I will.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /create_issue.*Denied.*Failed/ })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(/^The machine stopped answering/);
  expect(log()).not.toHaveTextContent('runtime_lost');
  expect(await axeViolations(container)).toEqual([]);
  server.on(MESSAGES, () => Response.json(ACCEPTED, { status: 202 }));
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  expect(server.callsTo(MESSAGES)[0]?.body).toEqual({ body: 'Open an issue' });
});

describe('a long conversation', () => {
  const TIMELINE = `GET ${path}/timeline`;
  const texts = (from: number, to: number) =>
    stored(
      Array.from({ length: to - from + 1 }, (_, index): StoredSessionEvent => {
        const turnId = uuid(200 + from + index);
        const created = message(from + index, 'user', `Message ${String(from + index)}`);
        return { v: 1, type: 'message.created', message: { ...created, turnId } };
      }),
      from,
    );

  it('is loaded piece by piece, and what is being read stays in place', async () => {
    const { server, user, container } = await openChat({ timeline: texts(11, 13), hasMore: true });
    server.on(TIMELINE, ({ query }) =>
      query.get('before') === '11' ? page(texts(5, 10), '5') : page(texts(1, 4)),
    );
    expect(await axeViolations(container)).toEqual([]);
    let scrollTop = 40;
    const heights = [1_000, 1_600];
    Object.defineProperties(log(), {
      scrollHeight: { get: () => heights[screen.queryByText('Message 5') ? 1 : 0], configurable: true },
      scrollTop: { get: () => scrollTop, set: (value: number) => (scrollTop = value), configurable: true },
    });
    const shown = screen.getByText('Message 11');
    await user.click(screen.getByRole('button', { name: 'Load earlier' }));
    expect(await screen.findByText('Message 5')).toBeInTheDocument();
    expect(scrollTop).toBe(640);
    expect(screen.getByText('Message 11')).toBe(shown);

    await user.click(screen.getByRole('button', { name: 'Load earlier' }));
    expect(await screen.findByText('Message 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load earlier' })).toBeNull();
    expect(log()).toHaveFocus();
    expect(screen.getAllByText(/^Message \d+$/).map(({ lastChild }) => lastChild?.textContent)).toEqual(
      Array.from({ length: 13 }, (_, index) => `Message ${String(index + 1)}`),
    );
  });

  it('can be asked for again when it did not load', async () => {
    const { server, user } = await openChat({ timeline: texts(11, 13), hasMore: true });
    server.on(TIMELINE, () => apiError(500, 'internal'));
    await user.click(screen.getByRole('button', { name: 'Load earlier' }));
    expect(await screen.findByText('Earlier messages could not be loaded')).toBeInTheDocument();
    server.on(TIMELINE, () => page(texts(9, 10)));
    await user.click(screen.getByRole('button', { name: 'Load earlier' }));
    expect(await screen.findByText('Message 9')).toBeInTheDocument();
  });
});

describe('the machine', () => {
  it('says how large it is, and what of that is always there', async () => {
    wide();
    const { stream } = await openChat();
    const details = await openRow('Details');
    expect(details).not.toHaveTextContent('Size');
    stream.send(machineIs({ size: { vcpus: 2, memoryMib: 1907, diskMib: null } }));
    expect(details).toHaveTextContent('Size2 vCPU, 1.9 GiB of memory');
    const guaranteed = { vcpus: 2, memoryMib: 2048 };
    stream.send(machineIs({ size: { vcpus: 128, memoryMib: 32_768, diskMib: 524_288, guaranteed } }));
    expect(details).toHaveTextContent('Size, at most128 vCPU, 32 GiB of memory, 512 GiB of disk');
    expect(details).toHaveTextContent('Size, guaranteed2 vCPU, 2 GiB of memory');
  });

  it('is followed in the panel and in the conversation, across a replacement', async () => {
    wide();
    const { stream, container } = await openChat();
    const details = await openRow('Details');
    expect(screen.getByRole('timer', { name: 'Pauses in' })).toBeInTheDocument();
    expect(screen.getByRole('timer', { name: 'Expires in' })).toHaveTextContent('6d 21h');
    stream.send(machineIs({ working: true }));
    expect(screen.queryByRole('timer', { name: 'Pauses in' })).toBeNull();
    // A turn that waits for an approval keeps the machine, whatever the last heartbeat said.
    stream.send(started, required, machineIs({}));
    expect(screen.queryByRole('timer', { name: 'Pauses in' })).toBeNull();

    stream.send(machineIs({ status: 'paused', idleDeadlineAt: null }));
    expect(screen.getByText(/The machine is paused\. Its files are kept/)).toBeInTheDocument();
    stream.send(machineIs({ status: 'destroyed' }), machineIs({ status: 'booting', generation: 2 }));
    expect(screen.getByRole('separator', { name: 'New machine' })).toHaveTextContent(
      'files from the previous one are gone',
    );
    expect(details).toHaveTextContent('MachineNumber 2');
    expect(await axeViolations(container)).toEqual([]);
  });

  /** What has an animation. Without one there is nothing that less motion would have to stop either. */
  const moving = () =>
    [...log().querySelectorAll('.glyph, .status-text')].map((element) => element.closest('p'));
  const FAILED_START = [
    machineIs({ status: 'booting' }),
    machineIs({ status: 'destroying', failure: 'boot_timeout' }),
    machineIs({ status: 'destroyed', failure: 'boot_timeout' }),
    machineIs({ status: 'booting', generation: 2 }),
    machineIs({ generation: 2 }),
  ];

  it('that did not start is not starting for ever, live and after a reload', async () => {
    const live = await openChat({ session: { ...session, machine: null } });
    const [booting, ...later] = FAILED_START;
    if (!booting) throw new Error('no start');
    live.stream.send(booting);
    expect(moving()).toHaveLength(2);
    expect(moving()[0]).toHaveTextContent(/^The machine is starting/);
    live.stream.send(...later);
    const said = log().textContent;
    expect(said).toMatch(
      /The machine did not start in time.*Continued on a new machine.*The machine is ready/,
    );
    expect(said).not.toContain('The machine is starting');
    expect(moving()).toEqual([]);
    live.unmount();

    await openChat({
      session: { ...session, machine: machine(now, { generation: 2 }) },
      events: FAILED_START,
    });
    expect(log().textContent).toBe(said);
    expect(moving()).toEqual([]);
  });

  it.each([
    ['requested', 'The machine did not start.'],
    ['provisioning', 'The machine did not start.'],
    ['booting', 'The machine did not start.'],
    ['resuming', 'The machine did not wake up.'],
    ['pausing', 'The machine was not paused: another one took its place.'],
    ['destroying', 'The machine was shut down and its files are gone.'],
  ] as const)('that was %s when another took its place stands still', async (status, text) => {
    const { stream } = await openChat({ session: { ...session, machine: null } });
    stream.send(machineIs({ status }));
    expect(moving()).not.toEqual([]);
    stream.send(machineIs({ status: 'running', generation: 2 }));
    expect(within(log()).getByText(text)).toBeInTheDocument();
    expect(moving()).toEqual([]);
  });

  it('moves in the conversation only as long as the session says so', async () => {
    // The answer to a change can be newer than the last event.
    await openChat({
      session: { ...session, machine: machine(now) },
      events: [machineIs({ status: 'booting' })],
    });
    expect(within(log()).getByText('The machine is ready.')).toBeInTheDocument();
    expect(moving()).toEqual([]);
  });

  it('leaves no call of an earlier turn running', async () => {
    const { stream } = await openChat();
    stream.send(
      started,
      ...[{ callId: 'a', connector: 'shell', tool: 'run', arguments: {} }].map(
        (call): StoredSessionEvent => ({ v: 1, type: 'tool.requested', turnId: TURN, ...call }),
      ),
    );
    expect(moving()).not.toEqual([]);
    stream.send({ v: 1, type: 'turn.started', turnId: uuid(77) });
    expect(within(log()).getByRole('button', { name: /run/ })).toHaveTextContent(/Stopped/);
  });

  it('warns before work is lost', async () => {
    const { stream } = await openChat();
    expect(screen.queryByText(/will be destroyed at/)).toBeNull();
    stream.send(machineIs({ willLoseWork: true }));
    expect(screen.queryByText(/will be destroyed at/)).toBeNull();
    stream.send(machineIs({ lifetimeDeadlineAt: new Date(now + 47 * 3_600_000).toISOString() }));
    expect(screen.getByText(/will be destroyed at/).closest('[role=alert]')).toHaveTextContent(
      'Push or export your work before then.',
    );
  });

  it('does not ask to save work from a machine that is being destroyed', async () => {
    const { stream } = await openChat();
    stream.send(
      machineIs({ status: 'destroying', lifetimeDeadlineAt: new Date(now + 60_000).toISOString() }),
    );
    expect(screen.queryByText(/will be destroyed at/)).toBeNull();
  });

  it('is destroyed only after a confirmation that says what is lost', async () => {
    const { server, user } = await openChat();
    server.on(`POST ${path}/end`, () => Response.json({ ...session, status: 'archived' }, { status: 202 }));
    await user.click(screen.getByRole('button', { name: `More options for ${session.title}` }));
    await user.click(await screen.findByRole('menuitem', { name: 'End session…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'End this session?' });
    expect(dialog).toHaveAccessibleDescription(/machine and its disk are destroyed.*conversation is kept/);
    expect(await axeViolations(dialog)).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'End session' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(server.callsTo(`POST ${path}/end`)).toHaveLength(1);
    // Ending archives, so nothing can be sent until the session is reopened.
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeDisabled();
  });
});

it('on a phone the session has one bar, with the navigation and its name', async () => {
  setWindowWidth(390);
  const { server, user } = await openChat();
  server.on(`PATCH ${path}`, ({ body }) => Response.json({ ...session, ...(body as object) }));
  expect(screen.getAllByRole('banner')).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'Open navigation' })).toHaveLength(1);

  await user.click(screen.getByRole('button', { name: `More options for ${session.title}` }));
  await user.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
  const title = screen.getByRole('textbox', { name: 'Title' });
  expect(title).toHaveFocus();
  await user.clear(title);
  await user.type(title, 'Shorter{Enter}');
  expect(await screen.findByRole('heading', { level: 1, name: 'Shorter' })).toBeInTheDocument();
});

it('renames, archives and shows the limits that apply', async () => {
  wide();
  const { server, user } = await openChat();
  server.on(`PATCH ${path}`, ({ body }) => Response.json({ ...session, ...(body as object) }));
  await user.click(screen.getByRole('button', { name: 'Rename' }));
  const title = screen.getByRole('textbox', { name: 'Title' });
  await user.clear(title);
  await user.type(title, 'A better title{Enter}');
  expect(await screen.findByRole('heading', { level: 1, name: 'A better title' })).toBeInTheDocument();

  expect(await openRow('Details')).toHaveTextContent(
    /15 minutes \(platform default\).*7 days \(set by the organization\)/,
  );
  await user.click(screen.getByRole('button', { name: 'More options for A better title' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Archive…' }));
  await user.click(await screen.findByRole('button', { name: 'Archive' }));
  // Below the conversation. The bar has the machine.
  expect(await screen.findAllByText('This session is archived. Reopen it to continue.')).not.toEqual([]);
  expect(server.callsTo(`PATCH ${path}`).map(({ body }) => body)).toEqual([
    { title: 'A better title' },
    { status: 'archived' },
  ]);
});

describe('the model and the permission mode', () => {
  const PATCH = `PATCH ${path}`;
  const answerChange = (server: FakeServer) =>
    server.on(PATCH, ({ body }) => Response.json({ ...session, ...(body as object) }));
  const button = (name: string) => screen.findByRole('button', { name });
  const changes = (server: FakeServer) => server.callsTo(PATCH).map(({ body }) => body);

  it('are changed from the composer, for the next message', async () => {
    const { server, user } = await openChat();
    answerChange(server);
    await user.click(await button('Model: Fake Standard'));
    const models = within(await screen.findByRole('group', { name: 'Model' }));
    expect(models.getByRole('menuitemradio', { name: /^Fake Deep/ })).toHaveTextContent('Pretends to think');
    await user.click(models.getByRole('menuitemradio', { name: /^Fake Deep/ }));
    await user.click(await button('Model: Fake Deep'));
    await user.click(await screen.findByRole('menuitem', { name: /^Effort/ }));
    // By touch: without a layout, a mouse on its way to the second menu closes it.
    const max = await screen.findByRole('menuitemradio', { name: /^Max/ });
    await user.pointer([{ keys: '[TouchA]', target: max }]);
    // An effort that the next model does not have is given up.
    await user.click(await button('Model: Fake Deep, effort max'));
    await user.click(await screen.findByRole('menuitemradio', { name: /^Fake Fast/ }));
    await user.click(await button('Permission mode: Auto'));
    await user.click(await screen.findByRole('menuitemradio', { name: /^Plan/ }));
    expect(await button('Permission mode: Plan')).toBeInTheDocument();
    expect(changes(server)).toEqual([
      { model: 'fake-deep', reasoningEffort: null },
      { model: 'fake-deep', reasoningEffort: 'max' },
      { model: 'fake-fast', reasoningEffort: null },
      { permissionMode: 'plan' },
    ]);
  });

  it('can be chosen with the keyboard, and have no accessibility problems', async () => {
    const { server, user, container } = await openChat({ activeTurn: { id: TURN, status: 'running' } });
    answerChange(server);
    (await button('Permission mode: Auto')).focus();
    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    expect(menu).toHaveTextContent('The running turn stays as it is');
    expect(await axeViolations(menu)).toEqual([]);
    await user.keyboard('ask{Enter}');
    expect(await button('Permission mode: Ask')).toBeInTheDocument();
    expect(changes(server)).toEqual([{ permissionMode: 'ask' }]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('takes the name of a model that is not listed', async () => {
    const { server, user } = await openChat();
    answerChange(server);
    await user.click(await button('Model: Fake Standard'));
    await user.click(await screen.findByRole('menuitem', { name: 'Another model…' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Another model' }));
    const input = dialog.getByRole('textbox', { name: 'Model ID' });
    await user.type(input, '--help{Enter}');
    expect(input).toBeInvalid();
    await user.clear(input);
    await user.type(input, 'my-own-1{Enter}');
    expect(await button('Model: my-own-1')).toBeInTheDocument();
    expect(changes(server)).toEqual([{ model: 'my-own-1', reasoningEffort: null }]);
  });

  it('say why something cannot be chosen, and that a change was refused', async () => {
    const settings = { 'tools.builtinEffect': { value: 'ask', source: 'project', capped: false } } as const;
    const { server, user } = await openChat({
      session: { ...session, harness: 'claude-code', effective: { ...session.effective, settings } },
    });
    server.on(PATCH, () => apiError(422, 'not_allowed_by_policy'));
    await user.click(await button('Permission mode: Ask'));
    const auto = await screen.findByRole('menuitemradio', { name: /^Auto/ });
    expect(auto).toHaveAttribute('aria-disabled', 'true');
    expect(auto).toHaveTextContent('Built-in tools have to ask in this session');
    await user.keyboard('{Escape}');
    await user.click(await button('Model: Default'));
    const fable = await screen.findByRole('menuitemradio', { name: /^Fable/ });
    expect(fable).toHaveAttribute('aria-disabled', 'true');
    expect(fable).toHaveTextContent('Not allowed by the settings of the organization');
    await user.click(screen.getByRole('menuitemradio', { name: /^Opus/ }));
    expect(await screen.findByText('Nothing was changed')).toBeInTheDocument();
    expect(await button('Model: Default')).toBeInTheDocument();
  });

  it('are not offered to somebody who only reads', async () => {
    await openChat({ role: 'viewer', messages: [message(1, 'user', 'Hi')] });
    expect(await screen.findByText(/Viewers cannot send messages/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Model|Permission mode):/ })).toBeNull();
  });

  it('are shown with the answer they gave, once, and where they changed', async () => {
    const uses = { model: 'fake-deep', reasoningEffort: 'max', permissionMode: 'plan' } as const;
    const previous = { model: null, reasoningEffort: null };
    await openChat({
      events: [
        { v: 1, type: 'message.created', message: message(1, 'user', 'Hi') },
        { ...started, ...uses },
        { v: 1, type: 'message.completed', turnId: TURN, message: message(2, 'assistant', 'Looking') },
        { v: 1, type: 'message.completed', turnId: TURN, message: message(3, 'assistant', 'Hello') },
        { v: 1, type: 'turn.completed', turnId: TURN, denied: [], cost: TURN_COST },
        {
          ...{ v: 1, type: 'session.model_changed', model: 'fake-fast', reasoningEffort: null },
          ...{ previous, reason: 'user' },
        },
        {
          ...{ v: 1, type: 'session.mode_changed', permissionMode: null, previous: 'plan' },
          reason: 'not_allowed',
        },
      ],
    });
    expect(
      await within(log()).findByText('Fake Deep · Max effort · Plan mode · 16.1K tokens · $0.02'),
    ).toBeInTheDocument();
    expect(within(log()).getByText('Model changed to Fake Fast')).toBeInTheDocument();
    expect(within(log()).getByText(/mode chosen before is not allowed any more.*auto/)).toBeInTheDocument();
  });
});

describe('the tokens of a turn', () => {
  const openTurn = async (cost?: TurnCost) => {
    const app = await openChat({
      events: [
        { v: 1, type: 'message.created', message: message(1, 'user', 'Hi') },
        { ...started, model: 'fake-deep' },
        { v: 1, type: 'message.completed', turnId: TURN, message: message(2, 'assistant', 'Hello') },
        { v: 1, type: 'turn.completed', turnId: TURN, denied: [], ...(cost && { cost }) },
      ],
    });
    return { ...app, line: await screen.findByRole('button', { name: /^Fake Deep/ }) };
  };

  it('are shown by kind over the line that has their sum, with its cost', async () => {
    const { user, line } = await openTurn({ ...TURN_COST, cacheWriteTokens: 60 });
    expect(line).toHaveTextContent('Fake Deep · 16.2K tokens · $0.02');
    await user.hover(line);
    const tip = await screen.findByRole('tooltip');
    for (const row of [
      'Input tokens 15,560',
      'read from the cache 14,300',
      'written to the cache 60',
      'Output tokens 640',
      'Total 16,200',
      'Cost $0.02',
    ]) {
      expect(tip).toHaveTextContent(row);
    }
    expect(line).toHaveAccessibleDescription(/Input tokens 15,560/);
  });

  it('are reached with the keyboard and with a finger', async () => {
    const { user, line } = await openTurn(TURN_COST);
    await user.pointer([{ keys: '[TouchA]', target: line }]);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Output tokens 640');
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('tooltip')).toBeNull();
    });
    act(() => {
      line.blur();
      line.focus();
    });
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Output tokens 640');
  });

  it('say what the harness did not report, and never call the price of a plan a cost', async () => {
    const { user, line } = await openTurn({
      ...{ ...TURN_COST, billed: false, partial: true },
      unreported: ['cacheWriteTokens'],
    });
    expect(line).not.toHaveTextContent('$');
    await user.hover(line);
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent('written to the cache not reported');
    expect(tip).toHaveTextContent('At list price, not paid $0.02');
    expect(tip).not.toHaveTextContent('Cost');
    expect(tip).toHaveTextContent('The turn was cut off');
  });

  it('are not made up for a turn without a report or a price', async () => {
    const silent = await openTurn();
    await silent.user.hover(silent.line);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Total not reported');
    silent.unmount();
    const unpriced = await openTurn({ ...TURN_COST, costMicros: null, costSource: 'none' });
    await unpriced.user.hover(unpriced.line);
    expect(await screen.findByRole('tooltip')).not.toHaveTextContent('Cost');
  });
});

describe('the model under an answer', () => {
  const claude: Session = { ...session, harness: 'claude-code' };
  it.each([
    ['claude-haiku-5-5', 'Haiku'],
    ['claude-sonnet-5-6-20261104', 'Sonnet'],
    ['claude-opus-5-6[1m]', 'Opus'],
    // Not known to this version, so it is not guessed.
    ['claude-opus-5-60', 'claude-opus-5-60'],
    ['claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001'],
  ])('%s is shown as %s', async (reportedModel, name) => {
    const { stream } = await openChat({ session: claude, messages: [message(1, 'user', 'Hi')] });
    stream.send(
      started,
      { v: 1, type: 'turn.model', turnId: TURN, reportedModel },
      { v: 1, type: 'message.completed', turnId: TURN, message: message(2, 'assistant', 'Hello') },
    );
    expect(await within(log()).findByText(name)).toBeInTheDocument();
  });
});

describe('the model of an Antigravity answer', () => {
  it.each([
    ['gemini-helium-high', null, 'Gemini Helium · High effort'],
    // What answered, not what was asked for.
    ['gemini-4-hydrogen-medium', 'low' as const, 'Gemini Hydrogen · Medium effort'],
    ['gemini-9-high', 'low' as const, 'gemini-9-high · Low effort'],
  ])('%s after asking for %s', async (reportedModel, reasoningEffort, text) => {
    const { stream } = await openChat({
      session: { ...session, harness: 'antigravity' },
      messages: [message(1, 'user', 'Hi')],
    });
    stream.send(
      { ...started, model: null, reasoningEffort },
      { v: 1, type: 'turn.model', turnId: TURN, reportedModel },
      { v: 1, type: 'message.completed', turnId: TURN, message: message(2, 'assistant', 'Hello') },
    );
    expect(await within(log()).findByText(text)).toBeInTheDocument();
  });
});

describe('what turns use', () => {
  const [plan] = demoAccountLimits(now, 'me');
  if (!plan) throw new Error('no example plan');
  const REFRESH = refreshOf(ACCOUNT_IDS.own);
  const onPlan: Session = { ...session, harness: 'claude-code', harnessAccountId: ACCOUNT_IDS.own };
  const full = (usedPercent: number) => ({
    ...plan,
    windows: plan.windows.map((window, index) => (index === 0 ? { ...window, usedPercent } : window)),
  });

  it('shows how full the plan is, again after each turn that says so', async () => {
    let limits = plan;
    const server = new FakeServer()
      .on(LIMITS, () => page([limits]))
      .on(REFRESH, () => Response.json({ outcome: 'unsupported', limits }));
    const { stream, user, container } = await openChat({ server, session: onPlan });
    const button = await screen.findByRole('button', { name: 'Usage limits, nearly used up' });
    // The numbers are for those who look.
    expect(button).toHaveTextContent('');
    expect(server.callsTo(REFRESH)).toEqual([]);
    await user.click(button);
    const details = within(await screen.findByRole('dialog', { name: 'Limits of this session’s account' }));
    expect(details.getByRole('meter', { name: 'Weekly limit' })).toHaveAttribute(
      'aria-valuetext',
      '41% used',
    );
    expect(details.getAllByText(/^Resets/)[0]).toHaveTextContent('Resets in 1 hour');
    expect(await axeViolations(container)).toEqual([]);
    await user.keyboard('{Escape}');
    limits = full(100);
    stream.send({ v: 1, type: 'turn.limits', turnId: TURN, limits: { plan: null, windows: [] } });
    expect(await screen.findByRole('button', { name: 'Usage limits, used up' })).toBeInTheDocument();
  });

  it('asks for the numbers of now each time the limits are opened, with the last ones in sight', async () => {
    const answer = deferred<Response>();
    const server = new FakeServer().on(LIMITS, () => page([plan])).on(REFRESH, () => answer.promise);
    const { user, container } = await openChat({ server, session: onPlan });
    await user.click(await screen.findByRole('button', { name: /^Usage limits/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Limits of this session’s account' });
    expect(within(dialog).getByRole('status')).toHaveTextContent('Refreshing…');
    const used = () => within(dialog).getByRole('meter', { name: '5-hour limit' });
    expect(used()).toHaveAttribute('aria-valuetext', '86% used');
    const observedAt = new Date().toISOString();
    const live = {
      ...{ ...plan, plan: 'max', source: 'live', observedAt },
      windows: plan.windows.map((window) => ({ ...window, usedPercent: 12, observedAt })),
    };
    answer.resolve(Response.json({ outcome: 'live', limits: live }));
    expect(await within(dialog).findByText(/^Updated/)).toHaveTextContent('Updated just now');
    expect(used()).toHaveAttribute('aria-valuetext', '12% used');
    expect(dialog).toHaveTextContent('My Claude planPlan: max');
    expect(dialog).not.toHaveTextContent(/Seen|last turns/);
    expect(await axeViolations(container)).toEqual([]);
    await user.keyboard('{Escape}');
    const button = await screen.findByRole('button', { name: 'Usage limits' });
    await user.click(button);
    await waitFor(() => {
      expect(server.callsTo(REFRESH)).toHaveLength(2);
    });
  });

  it.each([
    ['unsupported', /the login stored for Claude Code cannot read them.*reported it in the last turns/],
    ['login_refused', /did not accept the stored login.*reported it in the last turns/],
    ['unavailable', /unavailable right now.*reported it in the last turns/],
    ['turned_off', /^As the harness reported it in the last turns/],
    [null, /unavailable right now.*reported it in the last turns/],
  ])('keeps what the last turn reported when the answer is %s', async (outcome, text) => {
    const server = new FakeServer()
      .on(LIMITS, () => page([plan]))
      .on(REFRESH, () =>
        outcome === null ? apiError(500, 'internal') : Response.json({ outcome, limits: plan }),
      );
    const { user } = await openChat({ server, session: onPlan });
    await user.click(await screen.findByRole('button', { name: /^Usage limits/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Limits of this session’s account' });
    await waitFor(() => {
      expect(within(dialog).getByRole('status')).toHaveTextContent(text);
    });
    expect(within(dialog).getByRole('meter', { name: '5-hour limit' })).toHaveAttribute(
      'aria-valuetext',
      '86% used',
    );
    expect(within(dialog).getAllByText(/^Seen/)[0]).toHaveTextContent(/^Seen \d+ minutes ago$/);
  });

  it('names the account in the panel, and leaves its limits to the button by the message', async () => {
    const server = new FakeServer()
      .on(LIMITS, () => page([plan]))
      .on(HARNESSES, () => page(harnesses(harnessAccounts(now))));
    wide();
    await openChat({ server, session: onPlan });
    expect(await within(await section('Agent')).findByText('My Claude plan')).toBeInTheDocument();
    expect(within(await sessionPanel()).queryByRole('meter')).toBeNull();
    expect(screen.getByRole('button', { name: /^Usage limits/ })).toBeInTheDocument();
  });

  it('shows nothing about a plan for an account that has none', async () => {
    const server = new FakeServer().on(LIMITS, () => page([plan]));
    const other = { ...onPlan, harnessAccountId: ACCOUNT_IDS.shared };
    await openChat({ server, session: other });
    await waitFor(() => {
      expect(server.callsTo(LIMITS)).toHaveLength(1);
    });
    expect(screen.queryByRole('button', { name: /^Usage limits/ })).toBeNull();
  });

  it('says plainly that a limit ended a turn, and when it resets', async () => {
    const resetsAt = new Date(now + 5_400_000).toISOString();
    const { stream } = await openChat({ messages: [message(1, 'user', 'Hi')] });
    stream.send(started, {
      ...{ v: 1, type: 'turn.failed', turnId: TURN },
      error: 'The 5-hour usage limit of this account is reached.\n\nYou have hit your limit',
      limit: { window: 'five_hour', minutes: 300, resetsAt },
    });
    const alert = (await screen.findByText('The limit of the plan is reached')).closest('[role=alert]');
    expect(alert).toHaveTextContent(
      `5-hour limit: used up. It resets on ${formatDateTime(resetsAt)}. You have hit`,
    );
  });

  it('adds up the tokens and the cost of the session when somebody looks, and again after a turn', async () => {
    const usage = `GET ${path}/usage`;
    const server = new FakeServer().on(usage, () => Response.json(sessionUsage()));
    const { user, stream } = await openChat({ server, messages: [message(1, 'user', 'Hi')] });
    expect(server.callsTo(usage)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Session panel' }));
    const panel = await openRow('Usage');
    expect(within(panel).getByText('15,500')).toBeInTheDocument();
    expect(panel).toHaveTextContent('Cost$0.02');
    expect(panel).not.toHaveTextContent('list price');
    // The message waits for its turn, so this is the end of what the session is busy with.
    stream.send(started, { v: 1, type: 'turn.interrupted', turnId: TURN });
    await waitFor(() => {
      expect(server.callsTo(usage)).toHaveLength(2);
    });
    expect(panel).toBeInTheDocument();
  });

  it('says so where a turn was cut off before everything was reported', async () => {
    const usage = sessionUsage();
    const cut = { ...usage, total: { ...usage.total, partialTurns: 1 } };
    const server = new FakeServer().on(`GET ${path}/usage`, () => Response.json(cut));
    const { user } = await openChat({
      server,
      events: [
        { v: 1, type: 'message.created', message: message(1, 'user', 'Hi') },
        { ...started, model: 'fake-deep' },
        { v: 1, type: 'message.completed', turnId: TURN, message: message(2, 'assistant', 'Hel') },
        {
          ...{ v: 1, type: 'turn.interrupted', turnId: TURN, reason: 'user' },
          cost: { ...TURN_COST, partial: true },
        },
      ],
    });
    expect(await within(log()).findByText(/at least 16\.1K tokens/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Session panel' }));
    const panel = await openRow('Usage');
    expect(panel).toHaveTextContent('1 turn was cut off before the harness reported everything.');
  });

  it('has a row for each effort of a model that the harness names with it', async () => {
    wide();
    const { total } = sessionUsage('antigravity');
    const models = ['gemini-helium-high', 'gemini-helium-low'].map((label) => ({
      ...{ ...total, key: label, label },
    }));
    const server = new FakeServer().on(`GET ${path}/usage`, () => Response.json({ total, models }));
    await openChat({ server, session: { ...session, harness: 'antigravity' } });
    const panel = await openRow('Usage');
    expect(await within(panel).findByText('Gemini Helium, high')).toBeInTheDocument();
    expect(within(panel).getByText('Gemini Helium, low')).toBeInTheDocument();
  });

  it('says that there is no usage before the first turn reported it', async () => {
    wide();
    const none = { ...sessionUsage(), models: [] };
    const server = new FakeServer().on(`GET ${path}/usage`, () =>
      Response.json({ ...none, total: { ...none.total, turns: 0 } }),
    );
    const { user } = await openChat({ server });
    expect(await openRow('Usage')).toHaveTextContent('No turn has reported its tokens yet.');
    await user.click(screen.getByRole('button', { name: 'Usage' }));
    expect(screen.getByRole('button', { name: 'Usage:None' })).toBeVisible();
  });
});

describe('the connection', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is reported while it is away, and nothing is shown twice after it is back', async () => {
    const { stream } = await openChat({ messages: [message(1, 'user', 'Hi')] });
    stream.fail({ final: false });
    expect(screen.getByText('Reconnecting')).toBeInTheDocument();
    stream.open();
    expect(screen.queryByText('Reconnecting')).toBeNull();
    stream.send({ v: 1, type: 'message.created', message: message(1, 'user', 'Hi') });
    expect(within(log()).getAllByText('Hi')).toHaveLength(1);
  });

  it('is opened again by the page when the browser gives up, and by the person after that', async () => {
    const { streams, user } = await openChat();
    vi.useFakeTimers();
    for (let failures = 1; failures <= 6; failures += 1) {
      streams.at(-1)?.fail({ final: true });
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
    }
    vi.useRealTimers();
    expect(streams).toHaveLength(6);
    expect(screen.getByText('Live updates have stopped')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(streams).toHaveLength(7);
  });
});

it('offers the way back to the latest message after scrolling up', async () => {
  const { user, stream } = await openChat({ messages: [message(1, 'assistant', 'Long')] });
  const jump = () => screen.getByRole('button', { name: /^Jump to latest/, hidden: true });
  expect(jump()).toBeDisabled();
  let scrollTop = 0;
  const scrollTo = vi.fn();
  Object.defineProperties(log(), {
    scrollHeight: { value: 2000, configurable: true },
    clientHeight: { value: 500, configurable: true },
    scrollTop: { get: () => scrollTop, set: (value: number) => (scrollTop = value), configurable: true },
    scrollTo: { value: scrollTo, configurable: true },
  });
  scrollTop = 1500;
  fireEvent.scroll(log());
  fireEvent.wheel(log(), { deltaY: -500 });
  scrollTop = 200;
  fireEvent.scroll(log());
  await waitFor(() => {
    expect(jump()).toBeEnabled();
  });
  // Something new does not pull the page down, and the button says that there is some.
  expect(jump()).toHaveAccessibleName('Jump to latest');
  stream.send({ v: 1, type: 'message.created', message: message(2, 'assistant', 'More') });
  await waitFor(() => {
    expect(jump()).toHaveAccessibleName(/There is something new/);
  });
  expect(scrollTo).not.toHaveBeenCalled();
  await user.click(jump());
  expect(scrollTo).toHaveBeenCalled();
});

it('says over the page that there is no network, and only once', async () => {
  const { stream } = await openChat();
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event('offline'));
    stream.fail({ final: false });
  });
  expect(await screen.findByText(/^You are offline/)).toBeInTheDocument();
  expect(screen.queryByText('Reconnecting')).toBeNull();
  online.mockRestore();
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  expect(screen.queryByText(/^You are offline/)).toBeNull();
});

describe('the panel of a session', () => {
  const provider = { id: session.id, kind: 'daytona', name: 'team-eu' } as const;
  const tab = (name: string) => screen.getByRole('tab', { name });
  const shown = () => screen.queryByRole('tabpanel');
  const toggle = () => screen.getByRole('button', { name: 'Session panel' });
  const panel = () => screen.queryByRole('complementary', { name: 'Session panel' });
  const inRepository: Session = {
    ...session,
    ...{ harness: 'claude-code', provider },
    repository: {
      ...{ host: 'github', fullName: 'acme/web', url: 'https://github.com/acme/web', accountId: null },
      ...{ requestedRef: null, branch: 'feature/checkout', commit: null, status: 'ready', problem: null },
    },
  };
  const project = { id: session.projectId, name: 'Shop', slug: 'shop', createdAt: session.createdAt };
  const answers = () =>
    new FakeServer()
      .on(`GET ${path}/usage`, () => Response.json(sessionUsage()))
      .on(`GET ${path}/skills`, () => page([]))
      .on(`GET ${path}/plugins`, () => page([]))
      .on('GET /api/v1/orgs/acme/projects', () => page([project]));

  it('stands beside the conversation on a wide screen, with what matters first', async () => {
    wide();
    const { container } = await openChat({
      server: answers(),
      session: inRepository,
      secrets: [{ ...always, chosen: false }],
    });
    const repositories = await section('Repositories');
    expect(repositories).toHaveTextContent('Branch: feature/checkout');
    expect(within(repositories).getByRole('link', { name: 'acme/web' })).toHaveAttribute(
      'href',
      'https://github.com/acme/web',
    );
    const agent = await section('Agent');
    expect(agent).toHaveTextContent('Claude Code');
    // One line each, closed.
    expect(await within(agent).findByRole('button', { name: /^Connectors.*GitHub/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(await within(agent).findByRole('button', { name: /^Connections.*DEPLOY_TOKEN/ })).toBeVisible();
    expect(await within(agent).findByRole('button', { name: /^Usage.* tokens · \$0\.02/ })).toBeVisible();
    expect(within(agent).queryByRole('checkbox')).toBeNull();
    expect(within(agent).getByRole('button', { name: 'Private networks:None' })).toBeVisible();
    const details = await openRow('Details');
    expect(details).toHaveTextContent('ProviderDaytona: team-eu');
    expect(await within(details).findByText('Shop')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('shows every kind in Agent, in the same order, even before the first selection', async () => {
    wide();
    const { user } = await openChat({ server: answers(), connectors: [] });
    const agent = within(await section('Agent'));
    for (const name of ['Connectors', 'Skills', 'Plugins', 'Connections']) {
      expect(await agent.findByRole('button', { name: `${name}:None`, expanded: false })).toBeVisible();
    }
    await agent.findByRole('button', { name: /^Usage.* tokens/ });
    expect(agent.getAllByRole('heading', { level: 4 }).map(({ textContent }) => textContent)).toEqual([
      ...['Connectors: None', 'Skills: None', 'Plugins: None', 'Connections: None'],
      ...['Private networks: None', expect.stringMatching(/^Usage/) as string],
    ]);
    expect(agent.queryByRole('button', { name: /Add/ })).toBeNull();
    const choices = await openRow('Connections');
    expect(await within(choices).findByRole('checkbox', { name: /^PGPASSWORD/ })).not.toBeChecked();
    await user.click(agent.getByRole('button', { name: 'Connections' }));
    expect(agent.getByRole('button', { name: 'Connections:None', expanded: false })).toBeVisible();
    expect(
      within(await openRow('Private networks')).getByRole('link', { name: 'set one up' }),
    ).toHaveAttribute('href', '/o/acme/settings/secrets');
  });

  it('leaves out of Agent what a viewer could not choose and the session does not have', async () => {
    wide();
    await openChat({ server: answers(), connectors: [], role: 'viewer' });
    const agent = within(await section('Agent'));
    await agent.findByRole('button', { name: /^Usage.* tokens/ });
    expect(agent.getAllByRole('heading', { level: 4 })).toHaveLength(1);
  });

  it('has the section of the repositories without one too', async () => {
    wide();
    await openChat({ server: answers() });
    expect(await section('Repositories')).toHaveTextContent('No repository');
  });

  it('has the artifacts below the repositories, and no tab for outputs', async () => {
    wide();
    await openChat({ server: answers() });
    const overview = within(await openTab('Overview'));
    expect(await overview.findByRole('region', { name: 'Artifacts' })).toBeVisible();
    const sections = overview.getAllByRole('region');
    expect(sections).toHaveLength(3);
    for (const [index, name] of ['Agent', 'Repositories', 'Artifacts'].entries()) {
      expect(sections[index]).toHaveAccessibleName(name);
    }
    expect(within(screen.getByRole('tablist', { name: 'Session panel' })).getAllByRole('tab')).toHaveLength(
      4,
    );
  });

  it('says the name of a tab that has only room for its picture, and what its mark means', async () => {
    wide();
    await openChat();
    await openTab('Overview');
    act(() => {
      tab('Overview').focus();
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
    act(() => {
      tab('Files').focus();
    });
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Files');
    // The tooltip has a state of its own, which must not take the place of that of the tab.
    expect(tab('Overview')).toHaveAttribute('data-state', 'active');
    expect(tab('Files')).toHaveAttribute('data-state', 'inactive');
  });

  it('explains when no connections are available', async () => {
    wide();
    const { server } = await openChat({ server: answers() });
    server.on(BINDINGS, () => page([]));
    expect(await within(await openRow('Connections')).findByText(/no connections available/)).toBeVisible();
  });

  it('leaves nothing beside the conversation until somebody opens it, and remembers that and the tab', async () => {
    wide();
    const { user, unmount, router } = await openChat();
    expect(panel()).toBeNull();
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle());
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    expect(shown()).toHaveAccessibleName('Overview');
    await user.click(tab('Access'));
    expect(shown()).toHaveAccessibleName('Access');
    expect(router.state.location.search).toEqual({ view: 'access' });
    unmount();

    const again = await openChat();
    expect(shown()).toHaveAccessibleName('Access');
    await again.user.click(screen.getByRole('button', { name: 'Hide the panel' }));
    expect(panel()).toBeNull();
    expect(toggle()).toHaveFocus();
    expect(again.router.state.location.search).toEqual({});
    again.unmount();

    const last = await openChat();
    expect(panel()).toBeNull();
    await last.user.click(toggle());
    expect(shown()).toHaveAccessibleName('Access');
    await last.user.click(toggle());
    expect(panel()).toBeNull();
  });

  it('opens a tab with the keyboard, and not each one that the focus passes', async () => {
    wide();
    const { user } = await openChat();
    await user.click(toggle());
    act(() => {
      tab('Overview').focus();
    });
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}');
    expect(tab('Access')).toHaveFocus();
    expect(shown()).toHaveAccessibleName('Overview');
    await user.keyboard('{Enter}');
    expect(shown()).toHaveAccessibleName('Access');
  });

  it('is as wide in every tab, also on the whole page', async () => {
    wide();
    const { user, router } = await openChat();
    await user.click(toggle());
    const widthOf = () => panel()?.style.width;
    const before = widthOf();
    expect(before).toContain('rem');
    for (const name of ['Files', 'Changes', 'Access']) {
      await user.click(tab(name));
      expect(widthOf()).toBe(before);
    }
    await user.click(tab('Files'));
    await user.click(screen.getByRole('button', { name: 'Use the whole page' }));
    await user.click(tab('Overview'));
    expect(router.state.location.search).toEqual({ view: 'overview', wide: true });
    expect(widthOf()).toBe('');
    await user.click(screen.getByRole('button', { name: 'Show the conversation beside it' }));
    expect(widthOf()).toBe(before);
  });

  it('gets wider with the arrow keys, and remembers it', async () => {
    wide();
    const { user, unmount } = await openChat();
    await user.click(toggle());
    const handle = () => screen.getByRole('separator', { name: 'Width of the panel' });
    const before = Number(handle().getAttribute('aria-valuenow'));
    handle().focus();
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(handle()).toHaveAttribute('aria-valuenow', String(before + 2));
    unmount();
    await openChat();
    expect(handle()).toHaveAttribute('aria-valuenow', String(before + 2));
  });

  it('is a sheet on a narrow screen, closed at first', async () => {
    setWindowWidth(820);
    const { user } = await openChat({ session: inRepository });
    const toggle = screen.getByRole('button', { name: 'Session panel' });
    expect(screen.queryByText('acme/web')).toBeNull();
    await user.click(toggle);
    const sheet = await screen.findByRole('dialog', { name: 'Session panel' });
    expect(sheet).toContainElement(document.activeElement as HTMLElement);
    expect(within(sheet).getByRole('region', { name: 'Repositories' })).toHaveTextContent('acme/web');
    expect(within(await openRow('Connectors')).getByText('GitHub')).toBeInTheDocument();
    expect(await axeViolations(sheet)).toEqual([]);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(toggle).toHaveFocus();
  });

  it('marks what needs somebody, and nothing else', async () => {
    wide();
    const { unmount } = await openChat();
    expect(toggle()).not.toHaveAccessibleDescription();
    unmount();
    const { user } = await openChat({ connectors: [{ ...granted, needsCredential: true }] });
    // While it is closed, its button says it.
    await waitFor(() => {
      expect(toggle()).toHaveAccessibleDescription('Overview: something here does not work yet');
    });
    await user.click(toggle());
    expect(tab('Overview')).toHaveAccessibleDescription('Something here does not work yet');
    expect(tab('Changes')).not.toHaveAccessibleDescription();
  });
});

describe('budgets', () => {
  it('says once which one is nearly used, and which one is used up', async () => {
    const { stream } = await openChat();
    const warning = {
      v: 1,
      type: 'budget.warning',
      turnId: TURN,
      resetsAt: '2031-01-01T00:00:00.000Z',
    } as const;
    stream.send({ ...warning, scope: 'user', level: 'warning', percent: 83 });
    expect(log()).toHaveTextContent('83% of your cost budget for this month is used. It resets on');
    stream.send({ ...warning, scope: 'organization', level: 'exceeded', percent: 120 });
    expect(log()).toHaveTextContent(
      'The cost budget of the organization for this month is used up. No more turns with an API key start.',
    );
  });
});

describe('moving to another provider', () => {
  const MOVE = `POST ${path}/move`;
  const [local, , team] = providerDetails(now);
  if (!local || !team) throw new Error('no example providers');
  const here = { id: local.id, kind: local.kind, name: local.name };
  const there = { id: team.id, kind: team.kind, name: team.name };
  const atLocal: Session = { ...session, provider: here };
  const providers = (server: FakeServer, details = providerDetails(now)) =>
    server.on(PROFILES, () => Response.json(listProfiles(details)));
  const openMenu = async (user: Awaited<ReturnType<typeof openChat>>['user']) => {
    await user.click(screen.getByRole('button', { name: `More options for ${session.title}` }));
    return screen.findByRole('menuitem', { name: /^Move to another provider/ });
  };

  it('offers what can run the harness, says what is lost and moves', async () => {
    wide();
    const { server, user, stream } = await openChat({ session: { ...atLocal, harness: 'claude-code' } });
    providers(server);
    const moved = { ...atLocal, provider: there };
    server.on(MOVE, () => Response.json(moved, { status: 202 }));
    await user.click(await openMenu(user));
    const dialog = await screen.findByRole('dialog', { name: 'Move to another provider' });
    expect(dialog).toHaveAccessibleDescription(/The session is at Local now/);
    expect(dialog).toHaveTextContent(
      /Only the conversation moves.*Files on the current machine are not copied/,
    );
    const options = within(await within(dialog).findByRole('radiogroup', { name: 'New provider' }));
    // Neither the one it has nor one that is disabled.
    expect(options.queryByRole('radio', { name: 'Local' })).toBeNull();
    expect(options.queryByRole('radio', { name: /sandbox-us/ })).toBeNull();
    const unsuited = options.getByRole('radio', { name: 'AWS EC2: aws-ireland' });
    expect(unsuited).toBeDisabled();
    expect(unsuited).toHaveAccessibleDescription('It does not have Claude Code.');
    expect(options.getByRole('radio', { name: 'Daytona: team-eu' })).toHaveAccessibleDescription(
      `${TEAM_NOTE} 4 to 16 vCPU · 4 to 32 GiB · from 10 GiB disk · eu`,
    );
    const confirm = within(dialog).getByRole('button', { name: 'Move session' });
    expect(confirm).toBeDisabled();
    expect(await axeViolations(dialog)).toEqual([]);

    await user.click(options.getByRole('radio', { name: 'Daytona: team-eu' }));
    await user.click(confirm);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(server.callsTo(MOVE).map(({ body }) => body)).toEqual([{ providerProfileId: team.id }]);
    expect(await openRow('Details')).toHaveTextContent('Daytona: team-eu');
    stream.send({ v: 1, type: 'session.moved', from: here, to: there });
    expect(log()).toHaveTextContent(
      'Moved from Local to Daytona: team-eu. Files on the old machine were not copied.',
    );
  });

  it('shows why it was refused, and repeats the same request', async () => {
    const { server, user } = await openChat({ session: atLocal });
    providers(server);
    server.on(MOVE, () => apiError(409, 'session_busy', 'a turn is queued or running'));
    await user.click(await openMenu(user));
    const dialog = await screen.findByRole('dialog', { name: 'Move to another provider' });
    await user.click(await within(dialog).findByRole('radio', { name: 'Daytona: team-eu' }));
    const confirm = within(dialog).getByRole('button', { name: 'Move session' });
    await user.click(confirm);
    expect(await within(dialog).findByText('A turn is queued or running.')).toBeInTheDocument();
    await user.click(confirm);
    await waitFor(() => {
      expect(server.callsTo(MOVE)).toHaveLength(2);
    });
    const keys = server.callsTo(MOVE).map(({ headers }) => headers.get('Idempotency-Key'));
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('is not possible while a turn runs, and says so', async () => {
    const { user, stream } = await openChat({ session: atLocal });
    stream.send(started);
    const item = await openMenu(user);
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent('Wait until the agent is done, or stop it.');
  });

  it('says when there is nowhere to go', async () => {
    const { server, user } = await openChat({ session: atLocal });
    providers(server, [local]);
    await user.click(await openMenu(user));
    expect(await screen.findByText('There is no other provider')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move session' })).toBeDisabled();
  });
});

describe('directives of the scripted harness', () => {
  it('are suggested, chosen with the keyboard and never sent by accident', async () => {
    const { server, user, input } = await openChat();
    await user.type(input, '/re');
    const list = screen.getByRole('listbox', { name: 'Directives' });
    expect(within(list).getAllByRole('option')).toHaveLength(2);
    await user.keyboard('{ArrowDown}');
    expect(input).toHaveAttribute(
      'aria-activedescendant',
      within(list).getByRole('option', { name: /recall/ }).id,
    );
    await user.keyboard('{Tab}');
    expect(input).toHaveValue('/recall ');
    expect(input).toHaveFocus();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(server.callsTo(MESSAGES)).toEqual([]);
  });

  it('are not suggested for a real harness', async () => {
    const { user, input } = await openChat({ session: { ...session, harness: 'codex' } });
    await user.type(input, '/');
    // What the page and the harness do themselves is there.
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.getByRole('option', { name: /^\/compact/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /^\/clear/ })).toBeInTheDocument();
  });
});

describe('the row of the open session in the sidebar', () => {
  const SEEN = `PUT ${path}/seen`;
  const OWN = 'GET /api/v1/orgs/acme/sessions?pinned=without';
  const hide = (hidden: boolean) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(hidden ? 'hidden' : 'visible');
    fireEvent(document, new Event('visibilitychange'));
  };
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is read once the page shows it, again after a turn, and not while the tab is hidden', async () => {
    const { server, stream } = await openChat({ events: [started] });
    await waitFor(
      () => {
        expect(server.callsTo(SEEN)).toHaveLength(1);
      },
      { timeout: 3000 },
    );
    act(() => {
      hide(true);
    });
    stream.send({ v: 1, type: 'turn.completed', turnId: TURN, denied: [] });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(server.callsTo(SEEN)).toHaveLength(1);
    act(() => {
      hide(false);
    });
    await waitFor(
      () => {
        expect(server.callsTo(SEEN)).toHaveLength(2);
      },
      { timeout: 3000 },
    );
  });

  it('follows the conversation without waiting for the next look at the list', async () => {
    const server = new FakeServer().on(OWN, () => page([listed(session)]));
    const { stream } = await openChat({ server, events: [started] });
    const row = within(screen.getByRole('navigation', { name: 'Main' }));
    expect(await row.findByRole('link', { name: 'Fix the test' })).toHaveAttribute('aria-current', 'page');
    const before = server.callsTo(OWN).length;
    server.on(OWN, () => page([{ ...listed(session), state: 'awaiting_approval' }]));
    stream.send(required);
    await waitFor(() => {
      expect(row.getByRole('link', { name: 'Fix the test' })).toHaveAccessibleDescription(
        'Waits for approval · machine running',
      );
    });
    expect(server.callsTo(OWN).length).toBe(before + 1);
  });
});

it('shows its status once, in its bar', async () => {
  wide();
  const { stream } = await openChat();
  await openRow('Details');
  const bar = () => {
    const [glyph, ...others] = document.querySelectorAll('main header .glyph');
    expect(others).toEqual([]);
    return [glyph?.parentElement?.textContent, glyph?.parentElement?.title];
  };
  expect(bar()).toEqual(['Running', 'Machine running · agent is idle']);
  stream.send(started);
  expect(bar()).toEqual(['Working', 'Machine running · agent is working']);
  stream.send(required);
  expect(bar()).toEqual(['Needs approval', 'Waits for approval · machine running']);
  stream.send({ v: 1, type: 'turn.failed', turnId: TURN, error: 'It broke.' });
  expect(bar()).toEqual(['Failed', 'The last turn failed: It broke. · machine running']);
  expect((await openTab('Overview')).querySelector('.glyph')).toBeNull();
});

describe('what runs next to the agent', () => {
  const is = (id: string, change: Partial<Activity> = {}): StoredSessionEvent => ({
    ...{ v: 1, type: 'activity.updated', turnId: TURN },
    activity: activityOf({ turnId: TURN, id, startedAt: new Date(now).toISOString(), ...change }),
  });
  const does = (id: string, callId: string): StoredSessionEvent => ({
    ...{ v: 1, type: 'tool.requested', turnId: TURN, callId, activityId: id },
    ...{ connector: 'claude-code', tool: 'Bash', arguments: { command: 'git log' } },
  });
  const ended = {
    status: 'completed',
    ending: 'finished',
    endedAt: new Date(now + 9_000).toISOString(),
  } as const;
  const command = { kind: 'background_command', title: 'pnpm dev', detail: 'pnpm dev' } as const;
  const STOP = `POST ${path}/turns/${TURN}/activities/c/stop`;
  const cardOf = (name: RegExp) => within(log()).getByRole('button', { name });
  const running = (...events: StoredSessionEvent[]) =>
    openChat({ events: [started, ...events], activeTurn: { id: TURN, status: 'running' } });

  it('is a card that says what the subagent does now, and has all it did inside', async () => {
    const { stream, user, container } = await running(is('a', { title: 'Find callers' }));
    const card = cardOf(/^Subagent: Find callers/);
    expect(card).toHaveTextContent('Starting');
    stream.send(does('a', 'one'));
    expect(card).toHaveTextContent('Bash: git log');
    await user.click(card);
    const did = within(log()).getByRole('group', { name: 'What Find callers did' });
    expect(within(did).getByText('Running')).toBeInTheDocument();
    stream.send({ v: 1, type: 'activity.message', turnId: TURN, activityId: 'a', text: 'Found **three**' });
    expect(within(did).getByText('three')).toBeInTheDocument();
    stream.send(is('a', { title: 'Find callers', ...ended, result: 'Found **three**' }));
    expect(card).toHaveTextContent(/Done9s/);
    // Its result is what it said last. Once is enough.
    expect(within(log()).getAllByText('three')).toHaveLength(1);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('groups subagents that work at the same time', async () => {
    await running(is('a'), is('b', { ...ended, status: 'failed', result: 'No access' }), is('c', command));
    const group = within(log()).getByRole('region', { name: '2 subagents' });
    expect(group).toHaveTextContent('1 running · 1 failed');
    expect(within(group).getAllByRole('button')).toHaveLength(2);
  });

  it('shows the question of a subagent without opening its card', async () => {
    const question: Approval = { ...approval, source: 'harness', callId: 'one', activityId: 'a' };
    const asks: StoredSessionEvent = { v: 1, type: 'approval.required', turnId: TURN, approval: question };
    const { server, user } = await running(is('a', { title: 'Tidy up' }), does('a', 'one'), asks);
    server.on(APPROVE, () => Response.json({}));
    expect(cardOf(/^Subagent: Tidy up/)).toHaveTextContent('Waits for an approval');
    const card = within(log()).getByRole('group', { name: /^Allow/ });
    expect(card).toHaveTextContent('Asked by the subagent Tidy up');
    await user.click(within(card).getByRole('button', { name: 'Allow' }));
    expect(server.callsTo(APPROVE).length === 1).toBe(true);
  });

  it('shows the newest output of a command', async () => {
    const { stream, user } = await running(is('c', command));
    const card = cardOf(/^Background task: pnpm dev/);
    await user.click(card);
    expect(within(log()).getByText('No output yet.')).toBeInTheDocument();
    stream.send({ v: 1, type: 'activity.output', turnId: TURN, activityId: 'c', tail: 'one\nready' });
    expect(card).toHaveTextContent('ready');
    expect(within(log()).getByRole('group', { name: 'Latest output' })).toHaveTextContent('one ready');
  });

  it('lists everything next to the composer while something runs, and stops one', async () => {
    const { server, stream, user, container } = await running(
      is('a', { title: 'Look', stoppable: false }),
      is('c', command),
      {
        ...{ v: 1, type: 'agent.state', turnId: TURN, state: 'waiting' },
      },
    );
    server.on(STOP, () => Response.json({}, { status: 202 }));
    expect(within(log()).getByText('Answered. Still running: 1 subagent')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '1 subagent · 1 background task' }));
    const panel = screen.getByRole('dialog', { name: 'Activity in this session' });
    expect(panel).toHaveTextContent('Main agentAnswered, waits for 1 subagent');
    // Only what the harness can stop by itself.
    expect(within(panel).queryByRole('button', { name: 'Stop Look' })).toBeNull();
    await user.click(within(panel).getByRole('button', { name: 'Stop pnpm dev' }));
    expect(server.callsTo(STOP)).toHaveLength(1);
    stream.send(is('c', { ...command, stopping: true }));
    expect(within(panel).getByText('Stopping')).toBeInTheDocument();
    stream.send(is('c', { ...command, ...ended, status: 'cancelled', ending: 'stopped_by_user' }));
    // It is gone from here. The conversation says how it ended.
    expect(within(panel).queryByText('pnpm dev')).toBeNull();
    expect(cardOf(/^Background task: pnpm dev/)).toHaveTextContent('Stopped');
    expect(await axeViolations(container)).toEqual([]);

    // To its place in the conversation.
    await user.click(within(panel).getByRole('button', { name: /Look$/ }));
    await waitFor(() => {
      expect(cardOf(/^Subagent: Look/)).toHaveFocus();
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    stream.send(is('a', { title: 'Look', ...ended }));
    expect(screen.queryByRole('button', { name: /^1 / })).toBeNull();
  });

  const agentIs = (state: 'waiting' | 'working'): StoredSessionEvent => ({
    ...{ v: 1, type: 'agent.state', turnId: TURN, state },
  });
  const INTERRUPT = `POST ${path}/turns/${TURN}/interrupt`;

  it('goes on whatever is sent, and nothing asks about it', async () => {
    const { server, stream, user } = await running(is('c', command), is('a', { title: 'Look' }));
    const input = screen.getByRole('textbox', { name: 'Message' });
    expect(input).toHaveAccessibleDescription('The agent gets this when it is done');
    stream.send(agentIs('waiting'));
    expect(input).toHaveAccessibleDescription('The agent gets this now, and what runs goes on');
    server.on(MESSAGES, () => Response.json({ messageId: uuid(120), turnId: uuid(2) }, { status: 202 }));
    await user.type(input, 'Go on{Enter}');
    expect(server.callsTo(MESSAGES)).toHaveLength(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    stream.send({ v: 1, type: 'turn.joined', turnId: uuid(2), into: TURN });
    expect(screen.getByRole('button', { name: '1 subagent · 1 background task' })).toBeInTheDocument();
    // There is no agent to stop. Each of the others has its own button.
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('goes on when the agent is stopped', async () => {
    const { server, stream, user } = await running(is('c', command));
    server.on(INTERRUPT, () => Response.json({}, { status: 202 }));
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(server.callsTo(INTERRUPT).map(({ body }) => body)).toEqual([{ keepBackground: true }]);
    stream.send({ ...agentIs('waiting'), stopped: true } as StoredSessionEvent);
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(screen.getByRole('button', { name: '1 background task' })).toBeInTheDocument();
  });

  it('closes its list with the last of it, and leaves the person at the message', async () => {
    const { stream, user } = await running(is('c', command), agentIs('waiting'));
    await user.click(screen.getByRole('button', { name: '1 background task' }));
    expect(screen.getByRole('dialog', { name: 'Activity in this session' })).toBeInTheDocument();
    stream.send(is('c', { ...command, ...ended }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus();
    });
  });

  it('cannot be stopped by somebody who only reads', async () => {
    await openChat({
      role: 'viewer',
      events: [started, is('c', command)],
      activities: [],
      activeTurn: { id: TURN, status: 'running' },
    });
    fireEvent.click(cardOf(/^Background task/));
    expect(screen.queryByRole('button', { name: 'Stop pnpm dev' })).toBeNull();
  });
});

describe('a message that waits for the agent', () => {
  const waiting = uuid(2);
  const open = async () => {
    const opened = await openChat({
      messages: [message(1, 'user', 'Hi')],
      activeTurn: { id: TURN, status: 'running' },
    });
    opened.stream.send({
      ...{ v: 1, type: 'message.created' },
      message: { ...message(2, 'user', 'Look at the tests too'), turnId: waiting },
    });
    return opened;
  };

  it('can be given to it now', async () => {
    const { server, stream, user } = await open();
    const now = `POST ${path}/turns/${waiting}/send-now`;
    server.on(now, () => Response.json({}, { status: 202 }));
    await user.click(await screen.findByRole('button', { name: 'Send now' }));
    expect(server.callsTo(now)).toHaveLength(1);
    stream.send({ v: 1, type: 'turn.hurried', turnId: waiting });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
    });
  });

  it('can be taken back', async () => {
    const { server, user } = await open();
    const back = `POST ${path}/turns/${waiting}/interrupt`;
    server.on(back, () => Response.json({}, { status: 202 }));
    await user.click(await screen.findByRole('button', { name: 'Take back' }));
    expect(server.callsTo(back)).toHaveLength(1);
  });
});

describe('questions of an agent', () => {
  const questions = [
    {
      ...{ id: 'db', header: 'Store', question: 'Which database?', multiple: false },
      options: [
        { label: 'PostgreSQL', description: 'Runs already' },
        { label: 'SQLite', description: null },
      ],
    },
    {
      ...{ id: 'os', header: null, question: 'Which systems?', multiple: true },
      options: [
        { label: 'Linux', description: null },
        { label: 'macOS', description: null },
      ],
    },
  ];
  const asked: Approval = { ...approval, source: 'harness', tool: 'ask', arguments: {}, questions };
  const ask: StoredSessionEvent = { v: 1, type: 'approval.required', turnId: TURN, approval: asked };
  const open = (role: Role = 'member') =>
    openChat({
      role,
      events: [started, ask],
      pendingApprovals: [asked],
      activeTurn: { id: TURN, status: 'awaiting_approval' },
    });

  it('are a form with the answers to choose, and room for another', async () => {
    const { server, stream, user } = await open();
    server.on(APPROVE, () => Response.json(asked));
    const card = screen.getByRole('group', { name: 'The agent asks you' });
    const form = within(card);
    expect(form.getByRole('button', { name: 'Answer' })).toBeDisabled();
    expect(await axeViolations(card)).toEqual([]);
    await user.click(form.getByRole('radio', { name: 'SQLite' }));
    await user.click(form.getByRole('checkbox', { name: 'Linux' }));
    await user.type(form.getAllByRole('textbox', { name: 'Your own answer' })[1] ?? card, 'BSD');
    await user.click(form.getByRole('button', { name: 'Answer' }));
    const answers = { db: ['SQLite'], os: ['Linux', 'BSD'] };
    expect(server.callsTo(APPROVE).map(({ body }) => body)).toEqual([{ decision: 'allow', answers }]);
    const resolved: Approval = { ...asked, status: 'allowed', answers, answeredAt: asked.expiresAt };
    stream.send({ v: 1, type: 'approval.resolved', turnId: TURN, approval: resolved });
    expect(await screen.findByText('Linux, BSD')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();
  });

  it('are answered with a message that does not wait for the agent, which may wait for it', async () => {
    const { server, user } = await openChat({
      events: [
        started,
        { v: 1, type: 'question.asked', turnId: TURN, callId: 'q1', questions: questions.slice(0, 1) },
      ],
      activeTurn: { id: TURN, status: 'running' },
    });
    server.on(MESSAGES, () => Response.json({ messageId: uuid(120), turnId: uuid(2) }, { status: 202 }));
    const form = within(screen.getByRole('group', { name: 'The agent asks you' }));
    await user.click(form.getByRole('radio', { name: 'SQLite' }));
    await user.click(form.getByRole('button', { name: 'Answer' }));
    expect(server.callsTo(MESSAGES)[0]?.body).toEqual({ body: 'SQLite', sendNow: true });
  });

  it('can be left without an answer', async () => {
    const { server, user } = await open();
    server.on(APPROVE, () => Response.json(asked));
    await user.click(screen.getByRole('button', { name: 'Go on without an answer' }));
    expect(server.callsTo(APPROVE).map(({ body }) => body)).toEqual([{ decision: 'deny' }]);
  });

  it('are only shown to somebody who reads', async () => {
    await open('viewer');
    expect(screen.getByText('Which database?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();
  });
});
