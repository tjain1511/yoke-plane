import type { MachineServer, MachineServersView, Session, StoredSessionEvent } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations, setWindowWidth } from '@yoke/ui/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { listed, machine, ME, SESSION_IDS, sessions, TURN_ID } from '../../demo/demo-data.ts';
import { CONNECTOR_IDS, listConnectors } from '../../demo/demo-connectors.ts';
import { MACHINE_SERVERS, MACHINE_SIGN_INS } from '../../demo/demo-machine-servers.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { openTab, sessionPanel } from '../../testing/session-panel.ts';
import { snapshotOf } from '../../testing/snapshot.ts';
import { signInSteps } from './texts.ts';
// Loaded before the first test, see `renderApp`.
import '../chat/session-page.tsx';

const now = Date.now();
const example = sessions(now).find(({ id }) => id === SESSION_IDS.approval);
if (!example) throw new Error('no example session');
const session: Session = { ...example, machine: machine(now) };
const path = `/api/v1/orgs/acme/sessions/${session.id}`;
const SERVERS = `GET ${path}/machine-servers`;
const ENABLE = `PUT ${path}/repository-servers`;

const answer =
  (servers: readonly MachineServer[], change: Partial<MachineServersView> = {}) =>
  () =>
    Response.json({ supported: true, enabled: true, live: true, servers, ...change });
const changed = (servers: readonly MachineServer[], news: string[]): StoredSessionEvent => ({
  ...{ v: 1, type: 'servers.changed', turnId: TURN_ID },
  ...{ servers: [...servers], news },
});

beforeEach(() => {
  localStorage.clear();
  setWindowWidth(1440);
});

async function open(
  servers: readonly MachineServer[],
  {
    events = [],
    ownerUserId = session.ownerUserId,
  }: { events?: StoredSessionEvent[]; ownerUserId?: string } = {},
) {
  const shown = { ...session, ownerUserId };
  const server = new FakeServer({ ...ME, activeOrganizationSlug: 'acme' })
    .on(`GET ${path}`, () => Response.json(shown))
    .on(`GET ${path}/connectors`, () => page([]))
    .on('GET /api/v1/orgs/acme/connectors', () => page([]))
    .on(`GET ${path}/access`, () => apiError(403, 'forbidden'))
    .on(`GET ${path}/usage`, () => apiError(500, 'internal'))
    .on(`GET ${path}/outputs`, () => apiError(500, 'internal'))
    .on('GET /api/v1/orgs/acme/sessions', () => page([listed(shown)]))
    .on(SERVERS, answer(servers));
  const app = renderApp(`/o/acme/sessions/${session.id}`, server);
  await screen.findByRole('heading', { level: 1, name: session.title, hidden: true });
  const stream = app.streams.at(-1);
  if (!stream) throw new Error('no stream');
  stream.open();
  stream.send(snapshotOf(events, { session: shown }));
  return { ...app, server, stream };
}
async function openRow(user: Awaited<ReturnType<typeof open>>['user']) {
  const overview = within(await openTab('Overview'));
  await user.click(await overview.findByRole('button', { name: /^Connectors/ }));
  return overview;
}

describe('MCP servers on the machine of a session', () => {
  it('are in the panel with how they are, and can be removed', async () => {
    const { server, user } = await open(MACHINE_SERVERS);
    const overview = await openRow(user);
    const added = within(await overview.findByRole('list', { name: 'Added on this machine' }));
    expect(added.getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
      'browser-testsnpxConnected, 3 toolsRemove',
      'designshttps://mcp.designs.example.test/mcpNeeds a sign-in. In a terminal on the machine: claude mcp login designsRemove',
      'githubhttps://mcp.code.example.test/mcpNot used: the connector of this session with the same name is usedRemove',
    ]);
    expect(overview.getByText(/A new machine starts without them/)).toBeVisible();
    expect(await axeViolations(await sessionPanel())).toEqual([]);

    server.on(`POST ${path}/machine-servers/remove`, () => new Response(null, { status: 204 }));
    await user.click(added.getByRole('button', { name: 'Remove browser-tests' }));
    server.on(SERVERS, answer(MACHINE_SERVERS.slice(1)));
    const question = screen.getByRole('alertdialog', { name: 'Remove browser-tests?' });
    await user.click(within(question).getByRole('button', { name: 'Remove it' }));
    await waitFor(() => {
      expect(added.queryByText('browser-tests')).toBeNull();
    });
    expect(server.callsTo(`POST ${path}/machine-servers/remove`)).toMatchObject([
      { body: { name: 'browser-tests', origin: 'user' } },
    ]);
  });

  it('of a repository show all that they would run, and are enabled one by one', async () => {
    const { server, user } = await open(MACHINE_SERVERS);
    const overview = await openRow(user);
    const offered = within(await overview.findByRole('list', { name: 'From the repository' }));
    expect(offered.getByText(/^DATABASE_URL=.* npx -y @example\/database-mcp --read-only$/)).toBeVisible();
    server.on(ENABLE, () => new Response(null, { status: 204 }));
    await user.click(offered.getByRole('button', { name: 'Enable database' }));
    expect(server.callsTo(ENABLE)).toMatchObject([{ body: { digests: ['d'.repeat(64)], enabled: true } }]);
  });

  it('can only be looked at by others', async () => {
    const { user } = await open(MACHINE_SERVERS, { ownerUserId: '0193f3a0-0000-7000-8000-00000000ffff' });
    const overview = await openRow(user);
    await overview.findByRole('list', { name: 'From the repository' });
    expect(overview.queryByRole('button', { name: /^(Remove|Enable) / })).toBeNull();
  });

  it('are told about in the conversation, where those of the repository can be enabled', async () => {
    const news = ['designs', 'github', 'database', 'docs'];
    const { server, stream, user } = await open(MACHINE_SERVERS, {
      events: [changed(MACHINE_SERVERS, news)],
    });
    const log = within(screen.getByRole('log', { name: 'Conversation' }));
    expect(await log.findByText(/^This repository offers 2 MCP servers: database and docs/)).toBeVisible();
    expect(log.getByText(/The MCP server designs on the machine needs a sign-in/)).toHaveTextContent(
      'claude mcp login designs',
    );
    expect(log.getByText(/^The MCP server github on the machine is not used: the connector/)).toBeVisible();
    expect(log.queryByText(/browser-tests/)).toBeNull();

    server.on(ENABLE, () => new Response(null, { status: 204 }));
    const enabled = MACHINE_SERVERS.map((one) =>
      one.state === 'offered' ? { ...one, state: 'new' as const } : one,
    );
    server.on(SERVERS, answer(enabled));
    await user.click(await log.findByRole('button', { name: 'Enable them for this session' }));
    await waitFor(() => {
      expect(log.queryByRole('button', { name: 'Enable them for this session' })).toBeNull();
    });
    expect(server.callsTo(ENABLE)).toMatchObject([
      { body: { digests: ['d'.repeat(64), 'e'.repeat(64)], enabled: true } },
    ]);

    // Nothing to say, but the panel asks again.
    const before = server.callsTo(SERVERS).length;
    stream.send(changed(enabled, []));
    await waitFor(() => {
      expect(server.callsTo(SERVERS).length).toBeGreaterThan(before);
    });
    expect(log.getAllByText(/This repository offers/)).toHaveLength(1);
  });

  it('has a sign-in that its owner can keep for all their sessions', async () => {
    const { server, user } = await open([]);
    server
      .on('GET /api/v1/orgs/acme/connectors', () => Response.json(listConnectors([])))
      .on(`GET ${path}/machine-sign-ins`, () =>
        Response.json({
          items: [
            ...MACHINE_SIGN_INS,
            {
              name: 'short',
              url: 'https://short.example.test/mcp',
              place: 'harness',
              problem: 'not_renewable',
            },
          ],
        }),
      )
      .on(`POST ${path}/machine-sign-ins`, () =>
        Response.json({ connectorId: CONNECTOR_IDS.sketches, created: true }),
      );
    const overview = await openRow(user);
    await user.click(await overview.findByRole('button', { name: 'Use a sign-in in all my sessions' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('https://sketches.example.test/mcp')).toBeVisible();
    expect(dialog.getByText(/Check that the address is the one you signed in to/)).toBeVisible();
    expect(dialog.getByText(/the server gave nothing to renew it with/)).toBeVisible();
    expect(dialog.queryByRole('button', { name: /sign-in to short/ })).toBeNull();
    expect(await axeViolations(await screen.findByRole('dialog'))).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Use the sign-in to sketches in all my sessions' }));
    expect(await dialog.findByText(/sketches is now one of your connectors/)).toBeVisible();
    const { problem: _none, ...wanted } = MACHINE_SIGN_INS[0] ?? { problem: null };
    expect(server.callsTo(`POST ${path}/machine-sign-ins`)[0]?.body).toEqual(wanted);
  });
});

it('names the command for a sign-in where the program has one', () => {
  expect(signInSteps('codex', 'designs')).toEqual({ command: 'codex mcp login designs --no-browser' });
  expect(signInSteps('fake', 'designs')).toBeUndefined();
});
