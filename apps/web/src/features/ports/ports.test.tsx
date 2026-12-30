import {
  AccessEndReason,
  type AccessGrant,
  AccessRefusal,
  type AccessState,
  type Role,
  type Session,
} from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations, setWindowWidth } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { listed, machine, ME, sessions } from '../../demo/demo-data.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { snapshotOf } from '../../testing/snapshot.ts';
import { allowedHint, PAGE_ENDS, PAGE_REFUSALS, portProblem } from './port-texts.ts';

const now = Date.now();
const [example] = sessions(now);
if (!example) throw new Error('no example session');
const session: Session = { ...example, title: 'Fix the test', machine: machine(now) };
const path = `/api/v1/orgs/acme/sessions/${session.id}`;
const OPEN = `POST ${path}/pages`;

const grant = (changes: Partial<AccessGrant> = {}): AccessGrant => ({
  id: '00000000-0000-4000-8000-000000000077',
  sessionId: session.id,
  generation: 1,
  kind: 'page',
  port: 3000,
  viewOnly: false,
  clipboard: false,
  label: 'Preview',
  userId: ME.user.id,
  user: ME.user,
  createdAt: new Date(now).toISOString(),
  expiresAt: new Date(now + 3_600_000).toISOString(),
  connectedAt: null,
  endedAt: null,
  endReason: null,
  openedHere: true,
  ...changes,
});

async function openPanel({
  refusal = null,
  role = 'member',
  allowedPorts = ['1-65535'],
  grants = [],
}: { refusal?: AccessRefusal | null; role?: Role; allowedPorts?: string[]; grants?: AccessGrant[] } = {}) {
  let state: AccessState = {
    terminal: { available: false, refusal: 'disabled' },
    port: { available: refusal === null, refusal },
    page: { available: refusal === null, refusal },
    desktop: { available: false, refusal: 'disabled', mayDrive: false, watchFirst: false },
    allowedPorts,
    grants,
  };
  setWindowWidth(1440);
  const server = new FakeServer({
    ...ME,
    organizations: ME.organizations.map((organization) => ({ ...organization, role })),
  })
    .on(`GET ${path}`, () => Response.json(session))
    .on(`GET ${path}/connectors`, () => page([]))
    .on(`GET ${path}/access`, () => Response.json(state))
    .on('GET /api/v1/orgs/acme/sessions', () => page([listed(session)]));
  const app = renderApp(`/o/acme/sessions/${session.id}`, server);
  await screen.findByRole('heading', { level: 1, name: session.title });
  app.streams.at(-1)?.open();
  app.streams.at(-1)?.send(snapshotOf([], { session }));
  const has = (open: AccessGrant[]) => {
    state = { ...state, grants: open };
  };
  const show = () => screen.findByRole('region', { name: 'Ports' });
  /** Also opens the form, which is not there all the time. */
  const showForm = async () => {
    const panel = await show();
    await app.user.click(within(panel).getByRole('button', { name: 'Add a port' }));
    return panel;
  };
  return { ...app, server, has, show, showForm };
}

describe('opening a port', () => {
  it('sends the number and the name, and lists it with a link of its own', async () => {
    const { user, server, has, showForm, container } = await openPanel();
    const panel = await showForm();
    expect(await within(panel).findByText(/^No port is open/)).toBeInTheDocument();
    server.on(OPEN, () => {
      has([grant()]);
      return Response.json(grant(), { status: 201 });
    });
    await user.type(within(panel).getByRole('textbox', { name: /^Port/ }), '3000');
    await user.type(within(panel).getByRole('textbox', { name: /^Label/ }), ' Preview {Enter}');
    const link = await within(panel).findByRole('link', { name: /^Preview \(port 3000\)/ });
    expect(server.callsTo(OPEN)[0]?.body).toEqual({ port: 3000, label: 'Preview' });
    // The link holds no secret: the ticket is made when it is followed.
    expect(link).toHaveAttribute('href', `${path}/pages/${grant().id}/open`);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(panel).getByText(new RegExp(`Opened by ${ME.user.displayName}`))).toBeInTheDocument();
    expect(within(panel).getByRole('textbox', { name: /^Port/ })).toHaveValue('');
    await user.click(within(panel).getByRole('button', { name: 'Copy the address of Preview (port 3000)' }));
    expect(await navigator.clipboard.readText()).toBe(`${location.origin}${path}/pages/${grant().id}/open`);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('asks nothing for a port that cannot be right', async () => {
    const { user, server, showForm } = await openPanel({ allowedPorts: ['8000-8999'] });
    const panel = await showForm();
    expect(await within(panel).findByText(/^Allowed: 8000-8999\./)).toBeInTheDocument();
    const port = within(panel).getByRole('textbox', { name: /^Port/ });
    await user.type(port, '3000{Enter}');
    expect(within(panel).getByRole('alert')).toHaveTextContent('Port 3000 is not allowed here.');
    expect(port).toBeInvalid();
    await user.clear(port);
    await user.type(port, 'web{Enter}');
    expect(within(panel).getByRole('alert')).toHaveTextContent('Enter a number');
    expect(server.callsTo(OPEN)).toHaveLength(0);
  });

  it('shows why the API refused it', async () => {
    const { user, server, showForm } = await openPanel();
    server.on(OPEN, () => apiError(422, 'not_allowed_by_policy', 'port 3000 is not allowed here'));
    const panel = await showForm();
    await user.type(await within(panel).findByRole('textbox', { name: /^Port/ }), '3000{Enter}');
    expect(await within(panel).findByRole('alert')).toHaveTextContent('Port 3000 is not allowed here.');
  });
});

describe('open ports', () => {
  it('can be closed', async () => {
    const { user, server, has, show } = await openPanel({ grants: [grant({ label: null })] });
    const panel = await show();
    const remove = `DELETE ${path}/access/${grant().id}`;
    server.on(remove, () => {
      has([]);
      return Response.json(grant({ endedAt: new Date(now).toISOString(), endReason: 'ended_by_user' }));
    });
    await user.click(await within(panel).findByRole('button', { name: 'Close Port 3000' }));
    expect(await within(panel).findByText(/^No port is open/)).toBeInTheDocument();
    expect(server.callsTo(remove)).toHaveLength(1);
    expect(within(panel).getByRole('group', { name: 'Open ports' })).toHaveFocus();
    // Somebody who closes a port does not have to be told.
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('that ended while the details were hidden are reported when they are shown', async () => {
    const { user, server, has, show, queryClient } = await openPanel({ grants: [grant()] });
    await within(await show()).findByRole('link', { name: /^Preview/ });
    const toggle = screen.getByRole('button', { name: 'Session details' });
    await user.click(toggle);
    server.on(`GET ${path}/access/${grant().id}`, () => Response.json(grant({ endReason: 'idle' })));
    has([]);
    await queryClient.refetchQueries();
    await user.click(toggle);
    expect(await within(await show()).findByRole('alert')).toHaveTextContent('no longer open');
  });

  it('say why they ended when somebody else ended them', async () => {
    const { server, has, show } = await openPanel({ grants: [grant()] });
    const panel = await show();
    await within(panel).findByRole('link', { name: /^Preview/ });
    server.on(`GET ${path}/access/${grant().id}`, () => Response.json(grant({ endReason: 'disabled' })));
    has([]);
    await waitFor(
      () => {
        expect(within(panel).getByRole('alert')).toHaveTextContent(
          'Preview (port 3000) is no longer openA setting of your organization no longer allows it.',
        );
      },
      { timeout: 5_000 },
    );
    expect(within(panel).queryByRole('link')).not.toBeInTheDocument();
  }, 10_000);

  it('of another browser are listed without a link', async () => {
    const { show } = await openPanel({ grants: [grant({ openedHere: false })] });
    const panel = await show();
    expect(await within(panel).findByText(/in another browser/)).toBeInTheDocument();
    expect(within(panel).queryByRole('link')).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /^Copy/ })).not.toBeInTheDocument();
  });
});

describe('when no port can be opened', () => {
  it.each(['machine_not_running', 'disabled', 'not_configured'] as const)('says why: %s', async (refusal) => {
    const { show, server } = await openPanel({ refusal });
    const panel = await show();
    expect(await within(panel).findByText(PAGE_REFUSALS[refusal] ?? '')).toBeInTheDocument();
    expect(within(panel).queryByRole('textbox')).not.toBeInTheDocument();
    expect(server.callsTo(OPEN)).toHaveLength(0);
  });

  it('shows nothing to people who may not', async () => {
    const { server } = await openPanel({ role: 'viewer', refusal: 'permission' });
    expect(screen.getByRole('complementary', { name: 'Session details' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Ports' })).not.toBeInTheDocument();
    expect(server.callsTo(OPEN)).toHaveLength(0);
  });
});

it('has words for every reason', () => {
  expect(Object.keys(PAGE_ENDS).sort()).toEqual([...AccessEndReason.options].sort());
  expect(Object.keys(PAGE_REFUSALS).sort()).toEqual([...AccessRefusal.options].sort());
});

it('knows which ports are allowed', () => {
  expect(['0', '65536', '', '3e3'].map((port) => portProblem(port, ['1-65535']))).not.toContain(null);
  expect(['3000', '8000', '8999'].map((port) => portProblem(port, ['3000', '8000-8999']))).toEqual([
    null,
    null,
    null,
  ]);
  expect(portProblem('8080', [])).toBe('Port 8080 is not allowed here.');
  expect([['1-65535'], [], ['3000', '8000-8999']].map(allowedHint)).toEqual([
    null,
    'No port is allowed here.',
    'Allowed: 3000, 8000-8999',
  ]);
});
