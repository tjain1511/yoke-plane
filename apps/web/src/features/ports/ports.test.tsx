import {
  AccessEndReason,
  type AccessGrant,
  AccessRefusal,
  type AccessState,
  type Role,
  type Session,
  type SshOpened,
} from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations, setWindowWidth } from '@yoke/ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listed, machine, ME, sessions } from '../../demo/demo-data.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { openTab } from '../../testing/session-panel.ts';
import { snapshotOf } from '../../testing/snapshot.ts';
import { allowedHint, PAGE_ENDS, PAGE_REFUSALS, portProblem } from './port-texts.ts';
// Loaded before the first test, see `renderApp`.
import '../chat/session-page.tsx';

const now = Date.now();
const [example] = sessions(now);
if (!example) throw new Error('no example session');
const session: Session = { ...example, title: 'Fix the test', machine: machine(now) };
const path = `/api/v1/orgs/acme/sessions/${session.id}`;
const ADDRESS = 'https://3000-abcdefghijklmnop.ports.example.test/';
const OPEN = `POST ${path}/pages`;

const NO_SSH = { names: true, hasKey: false, directory: null };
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
  address: ADDRESS,
  public: false,
  followsServer: false,
  listens: true,
  ssh: null,
  ...changes,
});

async function openPanel({
  refusal = null,
  role = 'member',
  allowedPorts = ['1-65535'],
  grants = [],
  ...others
}: { refusal?: AccessRefusal | null; role?: Role } & Partial<AccessState> = {}) {
  let state: AccessState = {
    terminal: { available: false, refusal: 'disabled' },
    port: { available: refusal === null, refusal },
    page: { available: refusal === null, refusal },
    ssh: { ...NO_SSH, available: false, refusal: 'not_configured' },
    desktop: { available: false, refusal: 'disabled', mayDrive: false, watchFirst: false },
    allowedPorts,
    publicPages: true,
    listening: [],
    sshServer: null,
    grants,
    ...others,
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
  const has = (open: AccessGrant[], listening = state.listening) => {
    state = { ...state, grants: open, listening };
  };
  await openTab('Access');
  const show = () => screen.findByRole('region', { name: 'Ports' });
  /** Also opens the form, which is not there all the time. */
  const showForm = async () => {
    const panel = await show();
    await app.user.click(within(panel).getByRole('button', { name: 'Add a port' }));
    return panel;
  };
  return { ...app, server, has, show, showForm, state: () => state };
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
    // The link holds no secret: whoever follows it signs in first.
    expect(link).toHaveAttribute('href', ADDRESS);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(panel).getByText(/^Private/)).toBeInTheDocument();
    expect(within(panel).getByRole('textbox', { name: /^Port/ })).toHaveValue('');
    await user.click(within(panel).getByRole('button', { name: 'Copy the address of Preview (port 3000)' }));
    expect(await navigator.clipboard.readText()).toBe(ADDRESS);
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

  it('that ended while the panel was closed are reported when it is opened', async () => {
    const { user, server, has, show, queryClient } = await openPanel({ grants: [grant()] });
    await within(await show()).findByRole('link', { name: /^Preview/ });
    await user.click(screen.getByRole('button', { name: 'Hide the panel' }));
    server.on(`GET ${path}/access/${grant().id}`, () => Response.json(grant({ endReason: 'idle' })));
    has([]);
    await queryClient.refetchQueries();
    await openTab('Access');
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

  it('from before pages had addresses are listed without a link', async () => {
    const { show } = await openPanel({ grants: [grant({ address: null })] });
    const panel = await show();
    expect(await within(panel).findByText('Private')).toBeInTheDocument();
    expect(within(panel).queryByRole('link')).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /^Copy/ })).not.toBeInTheDocument();
  });
});

describe('a port whose server stopped', () => {
  const served = grant({ label: null, followsServer: true });
  const stopped = { ...served, listens: false };
  const PAGE = `GET ${path}/access/${served.id}`;
  const tab = () => screen.getByRole('tab', { name: /^Access/ });

  it('says so instead of leading there, and then leaves without a reload or a word', async () => {
    const { server, has, show, streams } = await openPanel({
      ...{ grants: [served], listening: [{ port: 3000, process: 'node' }] },
    });
    const panel = await show();
    expect(await within(panel).findByRole('link', { name: /^Port 3000/ })).toBeInTheDocument();
    expect(tab()).toHaveTextContent('1 way in is open');
    server.on(PAGE, () => Response.json({ ...stopped, endReason: 'server_stopped' }));
    has([stopped], []);
    streams.at(-1)?.send({ v: 1, type: 'ports.changed', listening: [], opened: [] });
    expect(await within(panel).findByText(/Not listening/)).toBeInTheDocument();
    expect(within(panel).getByText('Port 3000')).toBeInTheDocument();
    expect(within(panel).queryByRole('link')).not.toBeInTheDocument();
    expect(tab()).not.toHaveTextContent('open');
    has([]);
    await within(panel).findByText(/^No port is open/, undefined, { timeout: 5_000 });
    await waitFor(() => {
      expect(server.callsTo(PAGE)).toHaveLength(1);
    });
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
  }, 10_000);

  it('stays when somebody opened it by its number, and its link says what it is', async () => {
    const { user, show, container } = await openPanel({ grants: [grant({ listens: false })] });
    const panel = await show();
    const link = await within(panel).findByRole('link', { name: /^Preview .*Nothing listens on it now/ });
    expect(link).toHaveAttribute('href', ADDRESS);
    expect(within(panel).getByText(/Not listening/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(within(panel).getByRole('button', { name: 'More for Preview (port 3000)' }));
    await screen.findByRole('menuitem', { name: /QR code/ });
    expect(screen.queryByRole('menuitem', { name: /public/ })).not.toBeInTheDocument();
  });

  it('is not there while the machine does not run, whatever the last answer was', async () => {
    const { show, streams } = await openPanel({
      ...{ grants: [served, grant({ id: '00000000-0000-4000-8000-000000000079', port: 4000 })] },
      listening: [{ port: 5173, process: 'node' }],
    });
    const panel = await show();
    await within(panel).findByRole('link', { name: /^Port 3000/ });
    const paused = machine(now, { status: 'paused' });
    streams.at(-1)?.send({ v: 1, type: 'machine.status', machine: paused });
    await waitFor(() => {
      expect(within(panel).queryByRole('link')).not.toBeInTheDocument();
    });
    expect(within(panel).queryByText(/Port \d/)).not.toBeInTheDocument();
  });
});

describe('ports that the machine reports', () => {
  const listening = [
    { port: 5173, process: 'node' },
    { port: 9000, process: null },
  ];
  /** The new tab of the browser. */
  const tabs = () => {
    const replace = vi.fn();
    const page = document.implementation.createHTMLDocument();
    const open = vi.spyOn(window, 'open').mockReturnValue({
      location: { replace },
      close: vi.fn(),
      document: page,
    } as unknown as Window);
    return { open, replace, page };
  };
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('are listed when they may be opened, and open with one click', async () => {
    const { user, server, has, show } = await openPanel({ listening, allowedPorts: ['5000-5999'] });
    const panel = await show();
    const { open, replace, page } = tabs();
    const opened = grant({ port: 5173, label: null });
    server.on(OPEN, () => {
      has([opened]);
      return Response.json(opened, { status: 201 });
    });
    const button = await within(panel).findByRole('button', { name: 'Open port 5173' });
    expect(within(panel).queryByText('Port 9000')).not.toBeInTheDocument();
    await user.click(button);
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith(ADDRESS);
    });
    expect(page.title).toBe('Opening port 5173');
    await waitFor(
      () => {
        expect(page.body.textContent).toContain('A new address gets a certificate of its own first.');
      },
      { timeout: 2_000 },
    );
    // Before the answer came, or the browser would block it.
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(server.callsTo(OPEN)[0]?.body).toEqual({ port: 5173, followsServer: true });
    expect(await within(panel).findByRole('link', { name: /^Port 5173/ })).toBeInTheDocument();
    expect(within(panel).getByText(/· node/)).toBeInTheDocument();
  });

  it('are announced in the conversation, with a button for as long as something listens', async () => {
    const { user, streams, server } = await openPanel({ listening: listening.slice(0, 1) });
    const { open } = tabs();
    const opened = listening.map((one) => ({ ...one, process: 'node' }));
    streams.at(-1)?.send({ v: 1, type: 'ports.changed', listening: opened, opened });
    const log = await screen.findByText('node listens on port 5173.');
    expect(screen.getByText('node listens on port 9000.')).toBeInTheDocument();
    server.on(OPEN, () => apiError(409, 'machine_not_running', 'the machine is not running'));
    const [inConversation, ...others] = await screen.findAllByRole('button', { name: 'Open port 5173' });
    expect(others).toHaveLength(1);
    expect(log.closest('p')).toContainElement(inConversation ?? null);
    expect(screen.queryByRole('button', { name: 'Open port 9000' })).not.toBeInTheDocument();
    if (inConversation) await user.click(inConversation);
    expect(open).toHaveBeenCalled();
    expect(await screen.findByText('Port 5173 could not be opened')).toBeInTheDocument();
  });
});

describe('sharing a port', () => {
  const choose = async (user: Awaited<ReturnType<typeof openPanel>>['user'], name: RegExp) => {
    await user.click(await screen.findByRole('button', { name: 'More for Preview (port 3000)' }));
    await user.click(await screen.findByRole('menuitem', { name }));
  };

  it('with everybody needs a second click, and can be taken back', async () => {
    const { user, server, has, show } = await openPanel({ grants: [grant()] });
    const panel = await show();
    expect(await within(panel).findByText('Private')).toBeInTheDocument();
    const change = `PATCH ${path}/pages/${grant().id}`;
    server.on(change, () => {
      const isPublic = server.callsTo(change).length === 1;
      has([grant({ public: isPublic })]);
      return Response.json(grant({ public: isPublic }));
    });
    await choose(user, /^Make it public/);
    expect(server.callsTo(change)).toHaveLength(0);
    await user.click(await screen.findByRole('button', { name: 'Make it public' }));
    expect(await within(panel).findByText('Public')).toBeInTheDocument();
    await choose(user, /^Make it private/);
    expect(await within(panel).findByText('Private')).toBeInTheDocument();
    expect(server.callsTo(change).map(({ body }) => body)).toEqual([{ public: true }, { public: false }]);
  });

  it('is not offered where a setting forbids it', async () => {
    const { user, show } = await openPanel({ grants: [grant()], publicPages: false });
    await show();
    await user.click(await screen.findByRole('button', { name: 'More for Preview (port 3000)' }));
    expect(await screen.findByRole('menuitem', { name: /QR code/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /public/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /on your computer/ })).not.toBeInTheDocument();
  });

  it('with a phone shows a code to scan', async () => {
    const { user, baseElement } = await openPanel({ grants: [grant()] });
    await choose(user, /QR code/);
    expect(await screen.findByRole('img', { name: `QR code of ${ADDRESS}` })).toBeInTheDocument();
    expect(await axeViolations(baseElement)).toEqual([]);
  });
});

describe('programs of the person', () => {
  const server = {
    host: 'ssh.example.test',
    port: 2222,
    hostKey: { type: 'ssh-ed25519', fingerprint: 'SHA256:abc' },
  };
  const ssh = { ssh: { ...NO_SSH, available: true, refusal: null }, sshServer: server };
  const SSH = `POST ${path}/ssh`;
  const SSH_END = `DELETE ${path}/ssh`;
  const opened: SshOpened = {
    grant: grant({
      ...{ kind: 'ssh', port: null, address: null },
      ssh: { by: 'name', key: null, connections: 0 },
    }),
    server,
    username: 'y-secret',
    directory: '/work/app',
  };

  it('get in with a command, and the editor starts by itself', async () => {
    const app = await openPanel(ssh);
    app.server.on(SSH, () => Response.json(opened, { status: 201 }));
    await app.user.click(await screen.findByRole('button', { name: 'Open in editor' }));
    expect(await screen.findByText('ssh -p 2222 y-secret@ssh.example.test')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open VS Code again' })).toHaveAttribute(
      'href',
      'vscode://vscode-remote/ssh-remote+y-secret@ssh.example.test:2222/work/app?windowId=_blank',
    );
    expect(screen.getByText('SHA256:abc')).toBeInTheDocument();
    expect(app.server.callsTo(SSH)).toHaveLength(1);
    expect(await axeViolations(app.baseElement)).toEqual([]);
  });

  it('get a port of the machine on the computer of the person', async () => {
    const app = await openPanel({ ...ssh, grants: [grant()] });
    app.server.on(SSH, () => Response.json(opened, { status: 201 }));
    await app.user.click(await screen.findByRole('button', { name: 'More for Preview (port 3000)' }));
    await app.user.click(await screen.findByRole('menuitem', { name: /on your computer/ }));
    expect(
      await screen.findByText('ssh -N -L 3000:localhost:3000 -p 2222 y-secret@ssh.example.test'),
    ).toBeInTheDocument();
  });

  it('are listed while they may come in, and can be shut out', async () => {
    const app = await openPanel({ ...ssh, grants: [opened.grant] });
    const remove = `DELETE ${path}/access/${opened.grant.id}`;
    app.server.on(remove, () => {
      app.has([]);
      return Response.json(opened.grant);
    });
    expect(await screen.findByText(/^Not used yet/)).toBeInTheDocument();
    await app.user.click(await screen.findByRole('button', { name: /^End access: One-time name/ }));
    expect(await screen.findByText('Nobody has SSH access now.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Open for SSH' })).not.toBeInTheDocument();
    // The button is gone, and the keyboard is still in the same place.
    expect(screen.getByRole('group', { name: 'SSH access' })).toHaveFocus();
    expect(app.server.callsTo(remove)).toHaveLength(1);
  });

  it('are listed with their way in and their connections, and all shut out at once', async () => {
    const byKey = {
      ...opened.grant,
      id: '00000000-0000-4000-8000-000000000078',
      ssh: { by: 'key' as const, key: { name: 'laptop', fingerprintEnd: 'x7Kq90Zz' }, connections: 1 },
    };
    const byName = { ...opened.grant, ssh: { by: 'name' as const, key: null, connections: 2 } };
    const app = await openPanel({ ...ssh, grants: [byName, byKey] });
    const list = await screen.findByRole('list', { name: 'Open for SSH' });
    expect(within(list).getByText(/^2 connections open\. Ends/)).toBeInTheDocument();
    expect(within(list).getByText(/^1 connection open\. Ends/)).toBeInTheDocument();
    expect(within(list).getAllByText(new RegExp(`Opened by ${ME.user.displayName}`))).toHaveLength(2);
    expect(screen.getByText(/the key can log in again/)).toBeInTheDocument();
    expect(await axeViolations(app.container)).toEqual([]);
    app.server.on(SSH_END, () => {
      app.has([]);
      return Response.json({ ended: 2 });
    });
    await app.user.click(screen.getByRole('button', { name: 'End all SSH access' }));
    expect(await screen.findByText('Nobody has SSH access now.')).toBeInTheDocument();
    expect(app.server.callsTo(SSH_END)).toHaveLength(1);
  });

  it('that were not shut out are still there, with the reason', async () => {
    const app = await openPanel({ ...ssh, grants: [opened.grant] });
    app.server.on(`DELETE ${path}/access/${opened.grant.id}`, () => apiError(500, 'internal'));
    await app.user.click(await screen.findByRole('button', { name: /^End access: One-time name/ }));
    expect(await screen.findByText('SSH access was not ended')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Open for SSH' })).toBeInTheDocument();
  });

  it('get in with the key of the person where names are turned off, in one click', async () => {
    const app = await openPanel({
      ...ssh,
      ssh: { available: true, refusal: null, names: false, hasKey: true, directory: '/work/app' },
    });
    await app.user.click(await screen.findByRole('button', { name: 'Open in editor' }));
    expect(await screen.findByText(`ssh -p 2222 ${session.id}@ssh.example.test`)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open VS Code again' })).toHaveAttribute(
      'href',
      `vscode://vscode-remote/ssh-remote+${session.id}@ssh.example.test:2222/work/app?windowId=_blank`,
    );
    // No secret was asked for.
    expect(app.server.callsTo(SSH)).toHaveLength(0);
  });

  it('say that a key is needed, and where to add one', async () => {
    const app = await openPanel({
      ...ssh,
      ssh: { available: true, refusal: null, names: false, hasKey: false, directory: '/work/app' },
    });
    await app.user.click(await screen.findByRole('button', { name: 'SSH command' }));
    expect(await screen.findByText(/^SSH needs a key here/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings → SSH keys' })).toHaveAttribute(
      'href',
      '/o/acme/settings/ssh-keys',
    );
    expect(app.server.callsTo(SSH)).toHaveLength(0);
    expect(await axeViolations(app.baseElement)).toEqual([]);
  });

  it('get in with the key when names were turned off since the page asked', async () => {
    const app = await openPanel({ ...ssh, ssh: { ...ssh.ssh, hasKey: true } });
    app.server.on(SSH, () => {
      app.server.on(`GET ${path}/access`, () =>
        Response.json({ ...app.state(), ssh: { ...ssh.ssh, names: false, hasKey: true } }),
      );
      return apiError(422, 'not_allowed_by_policy', 'one-time SSH names are turned off');
    });
    await app.user.click(await screen.findByRole('button', { name: 'SSH command' }));
    expect(await screen.findByText(`ssh -p 2222 ${session.id}@ssh.example.test`)).toBeInTheDocument();
  });
});

describe('when no port can be opened', () => {
  it('says once that the machine does not run, and shows what is there when it does', async () => {
    const { server } = await openPanel({ refusal: 'machine_not_running' });
    const access = within(await openTab('Access'));
    expect(await access.findByRole('status')).toHaveTextContent(/^The machine is not running/);
    expect(access.getByRole('button', { name: 'Add a port' })).toBeDisabled();
    expect(access.getByText('Available when the machine runs')).toBeInTheDocument();
    expect(server.callsTo(OPEN)).toHaveLength(0);
  });

  it.each(['disabled', 'not_configured'] as const)('says why: %s', async (refusal) => {
    const { show, server } = await openPanel({ refusal });
    const panel = await show();
    expect(await within(panel).findByText(PAGE_REFUSALS[refusal] ?? '')).toBeInTheDocument();
    expect(within(panel).queryByRole('textbox')).not.toBeInTheDocument();
    expect(server.callsTo(OPEN)).toHaveLength(0);
  });

  it('shows nothing to people who may not', async () => {
    const { server } = await openPanel({ role: 'viewer', refusal: 'permission' });
    expect(await openTab('Access')).toHaveTextContent('Only members can reach the machine of a session.');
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
