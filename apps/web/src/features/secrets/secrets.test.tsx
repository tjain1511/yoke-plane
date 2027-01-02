import type { GitAccountView, Me, Role, SecretBindingView, SecretSourceView } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ME, projects } from '../../demo/demo-data.ts';
import { createDemoGovernance } from '../../demo/demo-governance.ts';
import { gitAccount } from '../../demo/demo-git.ts';
import { secretBindings, secretSources } from '../../demo/demo-secrets.ts';
import { apiError, deferred, FakeServer, page, type RecordedCall } from '../../testing/fake-server.ts';
import { kept } from '../../testing/kept.ts';
import { renderApp } from '../../testing/render-app.tsx';
// Loaded before the first test, see `renderApp`.
import './new-secret-source-page.tsx';
import './secret-source-page.tsx';
import './secrets-page.tsx';

const PAGES = '/o/acme/settings/secrets';
const ORG = '/api/v1/orgs/acme';
const SOURCES = `${ORG}/secret-sources`;
const BINDINGS = `${ORG}/secret-bindings`;
const SECRET = 'synthetic-secret-value-0123456789';

const signedInAs = (role: Role): Me => ({
  ...ME,
  activeOrganizationSlug: 'acme',
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});
const examples = secretSources(Date.now());
const [deploy, database, reports, registry] = examples;
const own = examples.find(({ scope }) => scope === 'personal');
if (!deploy || !database || !reports || !registry || !own) throw new Error('no examples');

function open(
  path = '',
  {
    role = 'admin',
    sources = examples,
    bindings = secretBindings(Date.now()),
    accounts = [gitAccount(Date.now())],
  }: {
    role?: Role;
    sources?: SecretSourceView[];
    bindings?: SecretBindingView[];
    accounts?: GitAccountView[];
  } = {},
) {
  const governance = createDemoGovernance(Date.now(), signedInAs(role));
  const settings = ({ route, query, body }: RecordedCall) => {
    const url = new URL(`${ORG}/settings?${query.toString()}`, 'http://test.invalid');
    return governance.route(route.split(' ')[0] ?? '', url, body) ?? apiError(500, 'internal');
  };
  const server = new FakeServer(signedInAs(role))
    .on(`GET ${ORG}/projects`, () => page(projects(Date.now())))
    .on(`GET ${SOURCES}`, () => page(sources))
    .on(`GET ${BINDINGS}`, () => page(bindings))
    .on(`GET ${ORG}/git/accounts`, () => page(accounts))
    .on(`GET ${ORG}/settings`, settings)
    .on(`PUT ${ORG}/settings`, settings);
  for (const source of sources) server.on(`GET ${SOURCES}/${source.id}`, () => Response.json(source));
  return { server, ...renderApp(`${PAGES}${path}`, server) };
}
const heading = (name: string | RegExp, level = 1) => screen.findByRole('heading', { level, name });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const items = (name: string) =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((item) => item.textContent);

const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
afterEach(() => {
  expect(JSON.stringify(logged.map((spy) => spy.mock.calls))).not.toContain(SECRET);
});

describe('the overview', () => {
  it('shows an admin the sources and who gets what', async () => {
    const { container } = open();
    await screen.findByRole('list', { name: 'Connections' });
    await screen.findByRole('list', { name: 'What sessions get' });
    await waitFor(() => {
      expect(items('What sessions get')[2]).toContain('Platform');
    });
    expect(items('What sessions get')).toEqual([
      expect.stringMatching(
        /^DEPLOY_TOKENAlwaysFrom Deploy token \(Fixed value\).*Every project: all sessions/,
      ),
      expect.stringMatching(
        /^PGPASSWORDPGUSEROptionalDoes not workFrom Production database.*Every project: sessions that choose it/,
      ),
      expect.stringMatching(/^Keys for AWS programsOptionalFrom Reports bucket.*Platform: sessions/),
      expect.stringMatching(/^REGISTRY_KEY.*Source disabled/),
      expect.stringMatching(/^NPM_TOKENAlwaysOnly yoursFrom My package registry.*all your sessionsRemove/),
      expect.stringMatching(/^A private networkOptionalFrom Office network \(Private network\)/),
    ]);
    expect(items('Connections')).toEqual([
      expect.stringMatching(/^Deploy tokenEnabledWorksFixed value/),
      expect.stringMatching(
        /^Production databaseEnabledFailingHashiCorp Vault.*Failing since 2 hours ago, so turns do not start/,
      ),
      expect.stringMatching(/^Reports bucketEnabledNot checkedAWS role/),
      expect.stringMatching(/^Old registry keyDisabled/),
      expect.stringMatching(/^Staging accountEnabledWorksAWS role/),
      expect.stringMatching(/^Office networkEnabledWorksPrivate network.*vpn\.example\.test:51820/),
      expect.stringMatching(/^Sandbox accountEnabledWorksAWS Identity Center.*Sandbox \/ Developer/),
      expect.stringMatching(/^My package registryOnly yoursEnabledWorksFixed value/),
    ]);
    // What everybody has to know who gives a value away.
    expect(
      screen.getByText(/^Values are on the whole machine: .*everybody who may use the machine can/),
    ).toBeVisible();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('has the token of the GitHub connection, and a switch for it', async () => {
    const { server, user, container } = open('', { role: 'member', sources: [own] });
    const token = await screen.findByRole('checkbox', {
      name: 'Give your sessions GITHUB_TOKEN and GH_TOKEN',
    });
    expect(token).toBeChecked();
    expect(token).toHaveAccessibleDescription(
      /From the account .*in every repository that it reaches, not only in those of the session/,
    );
    await user.click(token);
    await waitFor(() => {
      expect(token).not.toBeChecked();
    });
    expect(server.callsTo(`PUT ${ORG}/settings`)[0]?.body).toEqual({
      scope: 'user',
      changes: [{ key: 'git.machineToken', value: false }],
    });
    expect(await axeViolations(container)).toEqual([]);
  });

  it('says how to get a GITHUB_TOKEN to those without an account', async () => {
    open('', { role: 'member', sources: [], bindings: [], accounts: [] });
    expect(await screen.findByRole('link', { name: 'connect GitHub' })).toHaveAttribute(
      'href',
      '/o/acme/settings/git',
    );
  });

  it('explains what it is for when there is nothing, and what went wrong', async () => {
    const { container } = open('', { sources: [], bindings: [] });
    expect(await heading('No connection yet', 2)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('waits, and tries again after a failure', async () => {
    const answer = deferred<Response>();
    const { server, user } = open();
    server.on(`GET ${SOURCES}`, () => answer.promise);
    expect(await screen.findByText('Loading the page')).toBeInTheDocument();
    answer.resolve(apiError(403, 'forbidden', 'Not now.'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not now.');
    server.on(`GET ${SOURCES}`, () => page(examples));
    await user.click(button('Try again'));
    expect(await screen.findByRole('list', { name: 'Connections' })).toBeInTheDocument();
  });

  it('lets members change only their own', async () => {
    const { container } = open('', { role: 'member', sources: [own] });
    await screen.findByRole('list', { name: 'What sessions get' });
    expect(items('What sessions get')).toHaveLength(6);
    expect(screen.getAllByRole('button', { name: /^Remove/ })).toHaveLength(1);
    expect(button('Remove NPM_TOKEN from My package registry')).toBeInTheDocument();
    expect(items('Your connections')).toEqual([expect.stringMatching(/^My package registryOnly yours/)]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('tells members without one what theirs would be', async () => {
    open('', { role: 'member', sources: [] });
    expect(await screen.findByText(/^You have none of your own\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Give sessions a secret' })).toBeNull();
  });

  it.each([
    ['', 'viewer'],
    ['/new', 'viewer'],
    [`/${deploy.id}`, 'viewer'],
  ] as const)('is closed at %s to a %s', async (path, role) => {
    const { server } = open(path, { role });
    expect(await heading("You don't have permission")).toBeInTheDocument();
    expect(server.calls.filter(({ route }) => route.includes('secret'))).toEqual([]);
  });

  it('keeps members from those of the organization', async () => {
    const { server } = open(`/${deploy.id}`, { role: 'member' });
    server.on(`GET ${SOURCES}/${deploy.id}`, () => apiError(403, 'forbidden'));
    expect(await heading("You don't have permission")).toBeInTheDocument();
  });
});

describe('a new source', () => {
  it('stores a fixed value, and keeps it nowhere', async () => {
    const { server, user, router, queryClient, container } = open('/new');
    await heading('Add a connection');
    await user.click(button('Add connection'));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveAccessibleDescription(/Enter a name\.$/);
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
    expect(screen.getByLabelText(/^Value/)).toHaveAccessibleDescription(/Enter the value\.$/);
    expect(await axeViolations(container)).toEqual([]);

    server.on(`POST ${SOURCES}`, () =>
      apiError(409, 'conflict', 'a connection with this name already exists here'),
    );
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Deploy token');
    await user.type(screen.getByLabelText(/^Value/), SECRET);
    await user.click(button('Add connection'));
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Name' })).toHaveAccessibleDescription(
        /A connection with this name already exists here\.$/,
      );
    });
    // Gone also when it did not work.
    expect(screen.getByLabelText(/^Value/)).toHaveValue('');
    expect(kept(queryClient)).not.toContain(SECRET);

    server.on(`POST ${SOURCES}`, () => Response.json(deploy, { status: 201 }));
    await user.type(screen.getByLabelText(/^Value/), SECRET);
    await user.click(button('Add connection'));
    await heading(/^Deploy token/);
    expect(router.state.location.pathname).toBe(`${PAGES}/${deploy.id}`);
    expect(server.callsTo(`POST ${SOURCES}`).at(-1)?.body).toEqual({
      name: 'Deploy token',
      scope: 'organization',
      config: { kind: 'static' },
      credential: { value: SECRET },
    });
    expect(kept(queryClient)).not.toContain(SECRET);
    expect(router.state.location.href).not.toContain(SECRET);
  });

  it('of a member is only for them, and of a kind that they may add', async () => {
    const { server, user, container } = open('/new', { role: 'member', sources: [own] });
    await heading('Add a connection');
    expect(screen.queryByRole('combobox', { name: 'Can be used by' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'AWS role' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'HashiCorp Vault' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Private network' })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    server.on(`POST ${SOURCES}`, () => Response.json(own, { status: 201 }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'My package registry');
    await user.type(screen.getByLabelText(/^Value/), SECRET);
    await user.click(button('Add connection'));
    await heading(/^My package registry/);
    expect(server.callsTo(`POST ${SOURCES}`)[0]?.body).toMatchObject({ scope: 'personal' });
    await user.click(button('Give it to sessions'));
    expect(await screen.findByRole('dialog')).toHaveTextContent(/Programs in your sessions can read/);
  });

  it('asks for what the kind needs, and shows a refusal of the API', async () => {
    const { server, user, container } = open('/new');
    await heading('Add a connection');
    await user.click(screen.getByRole('radio', { name: 'AWS role' }));
    expect(screen.getByRole('textbox', { name: 'Role ARN' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Secret access key/)).toHaveAttribute('type', 'password');
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('radio', { name: 'HashiCorp Vault' }));
    expect(screen.queryByRole('textbox', { name: 'Role ARN' })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('radio', { name: 'Trust this installation' }));
    expect(screen.queryByLabelText(/^Secret ID/)).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Token' }));
    expect(screen.queryByLabelText(/^Role ID/)).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Vault');
    await user.type(screen.getByRole('textbox', { name: 'Address' }), 'http://10.0.0.1:8200');
    await user.type(screen.getByRole('textbox', { name: 'Path' }), 'team/app');
    await user.type(screen.getByLabelText(/^Vault token/), SECRET);
    server.on(`POST ${SOURCES}`, () =>
      apiError(400, 'validation_failed', 'this installation does not allow the address of this Vault'),
    );
    await user.click(button('Add connection'));
    expect(await screen.findByText(/^This installation does not allow the address/)).toBeInTheDocument();
    expect(server.callsTo(`POST ${SOURCES}`)[0]?.body).toMatchObject({
      config: { kind: 'vault', auth: 'token', engine: 'kv2', path: 'team/app' },
      credential: { token: SECRET },
    });
  });
});

describe('a private network', () => {
  const [office] = examples.filter(({ config }) => config.kind === 'vpn_wireguard');
  if (!office) throw new Error('no example network');
  const peers = [
    { address: '10.70.0.10', publicKey: 'first-public-key', inUse: true },
    { address: '10.70.0.11', publicKey: 'second-public-key', inUse: false },
  ];

  it('asks for the server and the ranges, and takes no whole internet', async () => {
    const { server, user, container } = open('/new');
    await heading('Add a connection');
    await user.click(screen.getByRole('radio', { name: 'Private network' }));
    expect(await axeViolations(container)).toEqual([]);
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Office');
    await user.type(screen.getByRole('textbox', { name: 'Server' }), 'vpn.example.test:51820');
    const key = 'c2VydmVyLXB1YmxpYy1rZXktZm9yLWEtdGVzdC0wMDA=';
    await user.type(screen.getByRole('textbox', { name: 'Public key of the server' }), key);
    const routes = screen.getByRole('textbox', { name: 'Routes' });
    await user.type(routes, '0.0.0.0/0');
    await user.type(screen.getByRole('textbox', { name: 'First address of a machine' }), '10.70.0.10');
    await user.click(button('Add connection'));
    expect(routes).toHaveAccessibleDescription(/Must be a private range/);
    await user.clear(routes);
    await user.type(routes, '10.20.0.0/16, 10.30.0.0/16');
    server.on(`POST ${SOURCES}`, () => Response.json(office, { status: 201 }));
    server.on(`GET ${SOURCES}/${office.id}/peers`, () => page(peers));
    await user.click(button('Add connection'));
    await heading(/^Office network/);
    const body = server.callsTo(`POST ${SOURCES}`).at(-1)?.body as { config: object };
    expect(body).toEqual({
      name: 'Office',
      scope: 'organization',
      config: {
        kind: 'vpn_wireguard',
        endpoint: 'vpn.example.test:51820',
        serverPublicKey: key,
        routes: ['10.20.0.0/16', '10.30.0.0/16'],
        firstAddress: '10.70.0.10',
        machines: 10,
        dnsServers: [],
        dnsDomains: [],
      },
    });
  });

  it('shows what the server has to know, and lets sessions join', async () => {
    const { server, user, container } = open(`/${office.id}`, { bindings: [] });
    server.on(`GET ${SOURCES}/${office.id}/peers`, () => page(peers));
    await heading(/^Office network/);
    expect(await screen.findByText(/PublicKey = first-public-key/)).toHaveTextContent(
      /AllowedIPs = 10\.70\.0\.10\/32/,
    );
    expect(screen.getByText(/^1 of 2 addresses are in use/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(button('Give it to sessions'));
    const dialog = await screen.findByRole('dialog', { name: 'Let machines join' });
    await user.click(within(dialog).getByRole('checkbox', { name: /^Do not run turns without it/ }));
    server.on(`POST ${BINDINGS}`, () => apiError(409, 'conflict', 'not now'));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(server.callsTo(`POST ${BINDINGS}`)[0]?.body).toEqual({
        sourceId: office.id,
        mode: 'always',
        delivery: { type: 'private_network', required: true },
      });
    });
  });
});

describe('a sign-in to AWS', () => {
  const portal = examples.find(({ config }) => config.kind === 'aws_sso');
  if (portal?.config.kind !== 'aws_sso' || !portal.signIn) throw new Error('no example portal');
  const { signIn, config } = portal;
  const SIGN_IN = `${SOURCES}/${portal.id}/aws-sign-in`;
  const { accountId, accountName, roleName, ...unchosen } = config;
  const pending: SecretSourceView = {
    ...portal,
    config: unchosen,
    signIn: {
      ...signIn,
      status: 'pending',
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://device.example.test/?user_code=ABCD-EFGH',
      codeExpiresAt: '2026-01-01T00:10:00.000Z',
      pollSeconds: 1,
      signedInAt: null,
    },
  };

  it('starts with where the access portal is', async () => {
    const { server, user, container } = open('/new', { role: 'member', sources: [] });
    await heading('Add a connection');
    await user.click(screen.getByRole('radio', { name: 'AWS Identity Center' }));
    expect(await axeViolations(container)).toEqual([]);
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Sandbox');
    await user.type(screen.getByRole('textbox', { name: 'AWS access portal' }), config.startUrl);
    await user.type(screen.getByRole('textbox', { name: 'Region of the Identity Center' }), 'Ireland');
    await user.type(screen.getByRole('textbox', { name: 'Region' }), 'eu-west-1');
    await user.click(button('Add connection'));
    const region = screen.getByRole('textbox', { name: 'Region of the Identity Center' });
    expect(region).toHaveAccessibleDescription(/Must be a region such as eu-west-1/);
    await user.clear(region);
    await user.type(region, 'eu-west-1');
    server.on(`POST ${SOURCES}`, () =>
      apiError(409, 'conflict', 'a connection with this name already exists'),
    );
    await user.click(button('Add connection'));
    await waitFor(() => {
      expect(server.callsTo(`POST ${SOURCES}`)[0]?.body).toEqual({
        name: 'Sandbox',
        scope: 'personal',
        config: unchosen,
      });
    });
  });

  it('shows the code of AWS, and notices when it was confirmed', async () => {
    const { server, user, container } = open(`/${portal.id}`, {
      sources: [{ ...portal, config: unchosen, signIn: null }],
    });
    await heading(/^Sandbox account/);
    let checked = pending;
    server
      .on(`POST ${SIGN_IN}`, () => Response.json(pending, { status: 201 }))
      .on(`POST ${SIGN_IN}/check`, () => Response.json(checked))
      .on(`GET ${SOURCES}/${portal.id}/aws-accounts`, () => page([{ id: accountId, name: accountName }]));
    await user.click(button('Sign in to AWS'));
    expect(await screen.findByText('ABCD-EFGH')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Open AWS' });
    expect(link).toHaveAttribute('href', pending.signIn?.verificationUri);
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(await axeViolations(container)).toEqual([]);
    checked = { ...pending, signIn };
    expect(await screen.findByRole('combobox', { name: 'Account' }, { timeout: 4_000 })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Permission set' })).toBeDisabled();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('chooses an account and a permission set of the person', async () => {
    const { server, user } = open(`/${portal.id}`);
    const ACCOUNTS = `GET ${SOURCES}/${portal.id}/aws-accounts`;
    const PUT = `PUT ${SOURCES}/${portal.id}/configuration`;
    server
      .on(ACCOUNTS, () => page([{ id: accountId, name: accountName }]))
      .on(`${ACCOUNTS}/${String(accountId)}/roles`, () => page([{ name: roleName }, { name: 'ReadOnly' }]))
      .on(PUT, () => Response.json({ ...portal, version: 2 }));
    const choice = await screen.findByRole('combobox', { name: 'Permission set' });
    await waitFor(() => {
      expect(choice).toBeEnabled();
    });
    await user.click(choice);
    await user.click(await screen.findByRole('option', { name: 'ReadOnly' }));
    await user.click(button('Use this permission set'));
    await waitFor(() => {
      expect(server.callsTo(PUT)[0]?.body).toEqual({ config: { ...config, roleName: 'ReadOnly' } });
    });
  });

  it('that ends says when, on the page and in the list', async () => {
    const endsAt = new Date(Date.now() + 2.5 * 3_600_000).toISOString();
    const ending = { ...portal, signIn: { ...signIn, endsAt } };
    const { server, unmount } = open(`/${portal.id}`, { sources: [ending] });
    server.on(`GET ${SOURCES}/${portal.id}/aws-accounts`, () => page([]));
    expect(await screen.findByText(/Sign-in expires in 2 hours\. AWS does not renew it\./)).toBeVisible();
    unmount();
    open('', { sources: [ending] });
    await screen.findByRole('list', { name: 'Connections' });
    expect(items('Connections')[0]).toContain('Sign-in expires in 2 hours');
  });

  it('that ended is offered again on every page to whoever signed in, until they say not now', async () => {
    const ended = { ...portal, bindings: 1, signIn: { ...signIn, status: 'ended' as const } };
    const { user, unmount, container } = open('', { sources: [ended] });
    const banner = await screen.findByRole('region', { name: 'Sign-in to AWS' });
    expect(banner).toHaveTextContent('Your AWS sign-in for Sandbox account has expired.');
    expect(within(banner).getByRole('button', { name: 'Sign in again' })).toBeVisible();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(within(banner).getByRole('button', { name: 'Not now' }));
    expect(banner).not.toBeInTheDocument();
    unmount();
    const other = { id: portal.id, displayName: 'Grace', email: 'grace@example.test' };
    for (const source of [
      ended,
      { ...ended, signIn: { ...ended.signIn, signedInAt: null, user: other } },
      // Nobody gets anything from it.
      { ...ended, signIn: { ...ended.signIn, signedInAt: null }, bindings: 0 },
    ]) {
      const app = open('', { sources: [source] });
      await screen.findByRole('list', { name: 'Connections' });
      expect(screen.queryByRole('region', { name: 'Sign-in to AWS' })).toBeNull();
      app.unmount();
    }
    const soon = { ...signIn, endsAt: new Date(Date.now() + 5 * 60_000).toISOString() };
    open('', { sources: [{ ...portal, bindings: 1, signIn: soon }] });
    expect(await screen.findByText('Your AWS sign-in for Sandbox account expires soon.')).toBeVisible();
  });

  it('is done again from the banner, which may go away meanwhile', async () => {
    let stored: SecretSourceView = { ...portal, bindings: 1, signIn: { ...signIn, status: 'ended' } };
    const { server, user } = open('', { sources: [stored] });
    server
      .on(`GET ${SOURCES}`, () => page([stored]))
      .on(`GET ${SOURCES}/${portal.id}`, () => Response.json(stored))
      .on(`POST ${SIGN_IN}`, () => {
        stored = { ...pending, bindings: 1 };
        return Response.json(stored, { status: 201 });
      })
      .on(`POST ${SIGN_IN}/check`, () => Response.json(stored));
    const banner = await screen.findByRole('region', { name: 'Sign-in to AWS' });
    await user.click(within(banner).getByRole('button', { name: 'Sign in again' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sign in to AWS again' });
    expect(await within(dialog).findByText('ABCD-EFGH')).toBeInTheDocument();
    await waitFor(() => {
      expect(banner).not.toBeInTheDocument();
    });
    expect(dialog).toBeInTheDocument();
    stored = { ...portal, bindings: 1 };
    expect(
      await screen.findByText('You are signed in to AWS', undefined, { timeout: 4_000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('of somebody else is not to choose from, and an ended one says so', async () => {
    const other = {
      id: '01900000-0000-7000-8000-000000000999',
      displayName: 'Grace',
      email: 'grace@example.test',
    };
    const theirs = { ...portal, signIn: { ...signIn, user: other } };
    const { server, user } = open(`/${portal.id}`, { sources: [theirs] });
    expect(await screen.findByText(/^Only they can choose another account/)).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Account' })).toBeNull();
    const ended = { ...signIn, status: 'ended' as const, problem: 'AWS ended the sign-in' };
    server.on(`DELETE ${SIGN_IN}`, () => Response.json({ ...portal, signIn: ended }));
    await user.click(button('Sign out of AWS'));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Sign out' }),
    );
    expect(await screen.findByText('Nobody is signed in any more')).toBeInTheDocument();
  });
});

describe('a source', () => {
  it('is checked, and says in words what is wrong', async () => {
    const { server, user, container } = open(`/${reports.id}`);
    await heading(/^Reports bucket/);
    expect(screen.getByText('Not checked yet.')).toBeInTheDocument();
    expect(screen.getByLabelText('Where the values come from')).toHaveTextContent(
      /role\/agents\/reports.*eu-west-1.*1 hour.*0c7721de/,
    );
    const CHECK = `POST ${SOURCES}/${reports.id}/validate`;
    const checked = (problem: string | null) =>
      Response.json({ ...reports, validation: { checkedAt: new Date().toISOString(), problem } });
    server.on(CHECK, () => checked('AWS refused the keys (AccessDenied)'));
    await user.click(button('Check'));
    expect(await screen.findByRole('alert')).toHaveTextContent('AWS refused the keys (AccessDenied).');
    expect(await axeViolations(container)).toEqual([]);
    server.on(CHECK, () => checked(null));
    await user.click(button('Check again'));
    expect(await screen.findByText('The connection works')).toBeInTheDocument();
    server.on(CHECK, () => apiError(500, 'internal', 'The database is resting.'));
    await user.click(button('Check again'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The database is resting.');
  });

  it('without a stored credential shows what the other side has to trust', async () => {
    const cloud = examples.find(({ identity }) => identity !== null);
    const { container } = open(`/${cloud?.id ?? ''}`);
    await heading('Let it in on the other side', 2);
    expect(screen.getByText('None is needed')).toBeInTheDocument();
    expect(container).toHaveTextContent(/AssumeRoleWithWebIdentity/);
    expect(container).toHaveTextContent(cloud?.identity?.subject ?? 'no subject');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('replaces its settings only together with the credential, and says why', async () => {
    const { server, user, queryClient, container } = open(`/${database.id}`);
    const PUT = `PUT ${SOURCES}/${database.id}/configuration`;
    server.on(PUT, () => Response.json({ ...database, version: 2 }));
    await heading(/^Production database/);
    await user.click(button('Replace settings'));
    expect(screen.getByText(/a stored one is never sent to an address/)).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Fixed value' })).toBeNull();
    const path = screen.getByRole('textbox', { name: 'Path' });
    expect(path).toHaveValue('database/creds/readonly');
    await user.click(button('Replace'));
    expect(screen.getByLabelText(/^Secret ID/)).toHaveAccessibleDescription(/Enter the secret ID\.$/);
    expect(server.callsTo(PUT)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
    await user.type(screen.getByLabelText(/^Role ID/), 'role');
    await user.type(screen.getByLabelText(/^Secret ID/), SECRET);
    await user.click(button('Replace'));
    await screen.findByRole('button', { name: 'Replace settings' });
    expect(server.callsTo(PUT)[0]?.body).toMatchObject({
      config: { kind: 'vault', path: 'database/creds/readonly' },
      credential: { roleId: 'role', secretId: SECRET },
    });
    expect(kept(queryClient)).not.toContain(SECRET);
  });

  it('is renamed, disabled, enabled and deleted', async () => {
    const { server, user, router } = open(`/${deploy.id}`);
    const PATCH = `PATCH ${SOURCES}/${deploy.id}`;
    const DELETE = `DELETE ${SOURCES}/${deploy.id}`;
    let stored = deploy;
    server
      .on(`GET ${SOURCES}/${deploy.id}`, () => Response.json(stored))
      .on(PATCH, ({ body }) => {
        stored = { ...stored, ...(body as Partial<SecretSourceView>) };
        return Response.json(stored);
      })
      .on(DELETE, () => new Response(null, { status: 204 }));
    await heading(/^Deploy token/);
    await user.click(button('Rename'));
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Release token');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rename' }));
    await heading(/^Release token/);

    await user.click(button('Disable'));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Disable Release token?' }));
    await user.click(dialog.getByRole('button', { name: 'Disable' }));
    expect(await screen.findByText('This connection is disabled')).toBeInTheDocument();
    await user.click(button('Enable'));
    await waitFor(() => {
      expect(screen.queryByText('This connection is disabled')).toBeNull();
    });
    expect(server.callsTo(PATCH).map(({ body }) => body)).toEqual([
      { name: 'Release token' },
      { status: 'disabled' },
      { status: 'active' },
    ]);

    await user.click(button('Delete'));
    const last = within(await screen.findByRole('alertdialog', { name: 'Delete Release token?' }));
    await user.click(last.getByRole('button', { name: 'Delete' }));
    await screen.findByRole('list', { name: 'Connections' });
    expect(router.state.location.pathname).toBe(PAGES);
    expect(server.callsTo(DELETE)).toHaveLength(1);
  });

  it('says since when it fails and for how many, and whether sessions need it', async () => {
    const since = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const failure = { since, code: 'unavailable', problem: 'Vault did not answer', sessions: 3 } as const;
    const validation = { checkedAt: since, problem: null };
    const failing = { ...database, required: false, failure, validation };
    const { server, user, container } = open(`/${database.id}`, { sources: [failing] });
    const alert = (await screen.findByText(/^Failing since/)).closest('[role=alert], [role=status], div');
    expect(alert).toHaveTextContent('Failing since 2 hours ago');
    expect(screen.getByText('Vault did not answer. 3 open sessions go on without it.')).toBeVisible();
    expect(screen.queryByText('The connection works')).toBeNull();
    const needed = screen.getByRole('switch', { name: 'Sessions need this connection' });
    expect(needed).not.toBeChecked();
    const PATCH = `PATCH ${SOURCES}/${database.id}`;
    server.on(PATCH, () => Response.json({ ...failing, required: true }));
    await user.click(needed);
    await waitFor(() => {
      expect(needed).toBeChecked();
    });
    expect(server.callsTo(PATCH)[0]?.body).toEqual({ required: true });
    expect(screen.getByText(/Turns do not start until it works again\./)).toBeVisible();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('that is gone is not found', async () => {
    const { server } = open(`/${registry.id}`, { sources: [] });
    server.on(`GET ${SOURCES}/${registry.id}`, () => apiError(404, 'not_found'));
    expect(await heading('Connection not found')).toBeInTheDocument();
  });
});

describe('giving sessions a secret', () => {
  const POST = `POST ${BINDINGS}`;
  const [binding] = secretBindings(Date.now());

  it('shows at the variable why it cannot be used', async () => {
    const { server, user, container } = open(`/${deploy.id}`);
    await heading(/^Deploy token/);
    await user.click(button('Give it to sessions'));
    const variable = await screen.findByRole('textbox', { name: 'Variable' });
    await user.type(variable, 'PATH');
    await user.click(button('Save'));
    expect(variable).toHaveAccessibleDescription(/The platform or the harness uses this variable itself\.$/);
    expect(server.callsTo(POST)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);

    server.on(POST, () => apiError(409, 'conflict', 'the connection "Other" already sets TOKEN here'));
    await user.clear(variable);
    await user.type(variable, 'TOKEN');
    await user.click(button('Save'));
    await waitFor(() => {
      expect(variable).toHaveAccessibleDescription(/The connection "Other" already sets TOKEN here\.$/);
    });

    server.on(POST, () => Response.json(binding, { status: 201 }));
    await user.clear(variable);
    await user.type(variable, 'NEW_TOKEN');
    await user.click(screen.getByRole('radio', { name: 'Those that choose it' }));
    await user.click(button('Save'));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(server.callsTo(POST).at(-1)?.body).toEqual({
      sourceId: deploy.id,
      mode: 'optional',
      delivery: { type: 'environment', variables: { NEW_TOKEN: 'value' } },
    });
  });

  it('offers AWS programs their own way, in the project of the source', async () => {
    const { server, user, container } = open(`/${reports.id}`);
    server.on(POST, () => Response.json(binding, { status: 201 }));
    await heading(/^Reports bucket/);
    await user.click(button('Give it to sessions'));
    expect(await screen.findByRole('combobox', { name: 'Sessions of' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Variable 3' })).toHaveValue('AWS_SESSION_TOKEN');
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('radio', { name: 'Fetched by AWS programs' }));
    expect(screen.queryByRole('textbox')).toBeNull();
    await user.click(button('Save'));
    await waitFor(() => {
      expect(server.callsTo(POST)[0]?.body).toEqual({
        sourceId: reports.id,
        projectId: reports.projectId,
        mode: 'always',
        delivery: { type: 'aws_container' },
      });
    });
  });

  it('is taken back after a confirmation', async () => {
    const { server, user } = open();
    const id = binding?.id ?? '';
    server.on(`DELETE ${BINDINGS}/${id}`, () => new Response(null, { status: 204 }));
    await screen.findByRole('list', { name: 'What sessions get' });
    await user.click(button('Remove DEPLOY_TOKEN from Deploy token'));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(server.callsTo(`DELETE ${BINDINGS}/${id}`)).toHaveLength(1);
    });
  });
});
