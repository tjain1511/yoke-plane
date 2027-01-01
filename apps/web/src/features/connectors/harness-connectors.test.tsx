import type { ConnectorDetail, ConnectorHarnessSignInStart, Me } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { CONNECTOR_IDS, connectorDetails, listConnectors } from '../../demo/demo-connectors.ts';
import { ME } from '../../demo/demo-data.ts';
import { apiError, FakeServer } from '../../testing/fake-server.ts';
import { kept } from '../../testing/kept.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { answerSettings, CONNECTORS } from '../../testing/settings-answers.ts';
// Loaded before the first test, see `renderApp`.
import './connector-page.tsx';
import './connectors-page.tsx';
import './new-connector-page.tsx';

const PAGES = '/o/acme/settings/connectors';
const API = '/api/v1/orgs/acme/connectors';
const ME_HERE: Me = { ...ME, activeOrganizationSlug: 'acme' };
const SIGN_IN_ID = '018f0000-0000-7000-8000-00000000abcd';
const CODE = 'synthetic-one-time-code-0123456789';
const RETURNED = `http://localhost:43127/callback?code=${CODE}&state=s`;

const all = connectorDetails(Date.now());
const example = all.find(({ id }) => id === CONNECTOR_IDS.sketches);
if (!example) throw new Error('no example');
const signedIn: ConnectorDetail = example;
const withStatus = (status: 'signed_out' | 'sign_in_again'): ConnectorDetail => ({
  ...signedIn,
  needsCredential: true,
  harnesses: [{ harness: 'claude-code', status, signedInAt: null }],
});
const ONE = `${API}/${signedIn.id}`;
const CHECK = 'POST /api/v1/orgs/acme/connector-address-checks';
const START = `POST ${ONE}/harness-sign-ins`;
const FINISH = `${START}/${SIGN_IN_ID}`;
const CANCEL = `DELETE ${ONE}/harness-sign-ins/${SIGN_IN_ID}`;
const started: ConnectorHarnessSignInStart = {
  id: SIGN_IN_ID,
  authorizationUrl: 'https://sketches.example.test/authorize?state=s',
  expiresAt: new Date(Date.now() + 300_000).toISOString(),
};

function open(path: string, connector: ConnectorDetail = signedIn) {
  const server = answerSettings(new FakeServer(ME_HERE), { connectors: [connector] });
  server.on(`GET ${ONE}`, () => Response.json(connector)).on(CHECK, () => Response.json({ kind: 'sign_in' }));
  return { server, ...renderApp(`${PAGES}${path}`, server) };
}

describe('a connector that the harness connects to', () => {
  it('is signed in to once, with the address that the browser ends at', async () => {
    const { server, user, queryClient, router } = open(`/${signedIn.id}`, withStatus('signed_out'));
    server.on(START, () => Response.json(started));
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Sign in to Sketchbook' }));
    await user.click(dialog.getByRole('button', { name: 'Start' }));
    expect(await dialog.findByRole('link', { name: /^Open sketches\.example\.test/ })).toHaveAttribute(
      'href',
      started.authorizationUrl,
    );
    expect(server.callsTo(START)[0]?.body).toEqual({ harness: 'claude-code' });
    expect(await axeViolations(document.body)).toEqual([]);

    const field = dialog.getByRole('textbox', { name: /^Address of that page/ });
    await user.type(field, 'https://sketches.example.test/home');
    await user.click(dialog.getByRole('button', { name: 'Finish' }));
    expect(field).toHaveAccessibleDescription(/This is not it/);
    expect(server.callsTo(FINISH)).toEqual([]);

    server.on(FINISH, () => Response.json(signedIn));
    await user.clear(field);
    await user.type(field, RETURNED);
    await user.click(dialog.getByRole('button', { name: 'Finish' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(server.callsTo(FINISH)[0]?.body).toEqual({ returnAddress: RETURNED });
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeVisible();
    // Nothing waits any more, and nothing of the code is left.
    expect(server.callsTo(CANCEL)).toEqual([]);
    expect(kept(queryClient)).not.toContain(CODE);
    expect(router.state.location.href).not.toContain(CODE);
  });

  it('takes the code that the page of Antigravity shows', async () => {
    const view = { harness: 'antigravity', status: 'signed_out', signedInAt: null } as const;
    const { server, user } = open(`/${signedIn.id}`, { ...withStatus('signed_out'), harnesses: [view] });
    server.on(START, () => Response.json(started)).on(FINISH, () => Response.json(signedIn));
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/Start only if you accept the terms/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Start' }));
    const field = await screen.findByRole('textbox', { name: /^Code of that page/ });
    await user.type(field, 'https://sketches.example.test/?code=x');
    await user.click(screen.getByRole('button', { name: 'Finish' }));
    expect(field).toHaveAccessibleDescription(/only the code/);
    await user.clear(field);
    await user.type(field, CODE);
    await user.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => {
      expect(server.callsTo(FINISH)[0]?.body).toEqual({ returnAddress: CODE });
    });
    expect(server.callsTo(START)[0]?.body).toEqual({ harness: 'antigravity' });
  });

  it('says why a sign-in failed, and starts again', async () => {
    const { server, user } = open(`/${signedIn.id}`, withStatus('sign_in_again'));
    server
      .on(START, () => Response.json(started))
      .on(FINISH, () =>
        apiError(422, 'harness_sign_in_failed', 'the server did not take the code', {
          reason: 'code_refused',
        }),
      );
    await user.click(await screen.findByRole('button', { name: 'Sign in again' }));
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    await user.type(await screen.findByRole('textbox', { name: /^Address of that page/ }), RETURNED);
    await user.click(screen.getByRole('button', { name: 'Finish' }));
    expect(await screen.findByText(/It works once, for a few minutes/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Start again' }));
    expect(await screen.findByRole('button', { name: 'Start' })).toBeVisible();
  });

  it('ends a sign-in that the person leaves', async () => {
    const { server, user } = open(`/${signedIn.id}`, withStatus('signed_out'));
    server.on(START, () => Response.json(started)).on(CANCEL, () => new Response(null, { status: 204 }));
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    await screen.findByRole('textbox', { name: /^Address of that page/ });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(server.callsTo(CANCEL)).toHaveLength(1);
    });
  });

  it('is signed out of after a question that says what stays', async () => {
    const { server, user, container } = open(`/${signedIn.id}`);
    expect(await screen.findByText(/calls do not pass the connector gateway/)).toBeVisible();
    expect(screen.getByRole('heading', { name: /OAuth client/ })).toBeVisible();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    const question = within(await screen.findByRole('alertdialog'));
    expect(question.getByText(/The server is not told/)).toBeVisible();
    const END = `DELETE ${ONE}/harnesses/claude-code/sign-in`;
    server.on(END, () => Response.json(withStatus('signed_out')));
    await user.click(question.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeVisible();
    expect(server.callsTo(END)).toHaveLength(1);
  });
});

describe('a server that registers nobody', () => {
  const PUT = `PUT ${ONE}/oauth`;
  const signedOut = withStatus('signed_out');
  const entered: ConnectorDetail = {
    ...signedOut,
    oauth: {
      ...{ status: 'signed_out', issuer: null, scopes: [] },
      client: { clientId: 'own-application', source: 'entered', hasSecret: true, callbackPort: 28_431 },
    },
  };

  it('is not offered to sign in to before somebody entered a client', async () => {
    const { server, user } = open(`/${signedIn.id}`, signedOut);
    server.on(CHECK, () => Response.json({ kind: 'own_application' }));
    await user.click(await screen.findByRole('button', { name: 'Enter a client ID' }));
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/^http:\/\/localhost:2\d{4}\/callback$/)).toBeVisible();
    expect(await axeViolations(document.body)).toEqual([]);
    const port = dialog.getByRole('textbox', { name: 'Port' });
    await user.clear(port);
    await user.type(port, '80');
    await user.type(dialog.getByRole('textbox', { name: 'Client ID' }), 'own-application');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(port).toHaveAccessibleDescription(/from 1024 to 65535/);
    await user.clear(port);
    await user.type(port, '28431');
    expect(dialog.getByText('http://localhost:28431/callback')).toBeVisible();
    await user.type(dialog.getByLabelText('Client secret'), 'synthetic-client-secret');
    server.on(PUT, () => Response.json(entered)).on(START, () => Response.json(started));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(server.callsTo(PUT)[0]?.body).toEqual({
      client: {
        ...{ clientId: 'own-application', clientSecret: 'synthetic-client-secret', callbackPort: 28_431 },
      },
      scopes: [],
    });
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    expect(await screen.findByText(/needs exactly/)).toHaveTextContent('http://localhost:28431/callback');
  });

  it('shows the page of the vendor as the redirect address for Antigravity, and asks for no port', async () => {
    const view = { harness: 'antigravity', status: 'signed_out', signedInAt: null } as const;
    const { server, user } = open(`/${signedIn.id}`, { ...signedOut, harnesses: [view] });
    server.on(CHECK, () => Response.json({ kind: 'own_application' })).on(PUT, () => Response.json(entered));
    await user.click(await screen.findByRole('button', { name: 'Enter a client ID' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('https://antigravity.google/oauth-callback')).toBeVisible();
    expect(dialog.queryByRole('textbox', { name: 'Port' })).toBeNull();
    await user.type(dialog.getByRole('textbox', { name: 'Client ID' }), 'own-application');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(server.callsTo(PUT)[0]?.body).toEqual({ client: { clientId: 'own-application' }, scopes: [] });
    });
  });

  it('shows the redirect address of each program, where they differ', async () => {
    const codex = { harness: 'codex', status: 'signed_out', signedInAt: null } as const;
    const harnesses = [...(entered.harnesses ?? []), { ...codex, callbackPath: '/callback/eN395JHVbs57' }];
    open(`/${signedIn.id}`, { ...entered, harnesses });
    expect(await screen.findByText('Redirect addresses')).toBeVisible();
    expect(
      screen.getByText('http://localhost:28431/callback http://localhost:28431/callback/eN395JHVbs57'),
    ).toBeVisible();
  });

  it('tells whoever does not manage the connector who can', async () => {
    const { server } = open(`/${signedIn.id}`, { ...signedOut, scope: 'organization', manageable: false });
    server.on(CHECK, () => Response.json({ kind: 'own_application' }));
    expect(await screen.findByText(/An administrator has to make an application/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Sign in|Enter a client/ })).toBeNull();
  });

  it('points to the connector with the same address that the person is signed in to', async () => {
    const { server } = open(`/${signedIn.id}`, signedOut);
    const other = { ...signedIn, id: CONNECTOR_IDS.design, displayName: 'Kept sketches' };
    server.on(CONNECTORS, () => Response.json(listConnectors([signedOut, other])));
    expect(await screen.findByText(/You are signed in to Kept sketches/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'that connector' })).toHaveAttribute(
      'href',
      expect.stringContaining(CONNECTOR_IDS.design),
    );
  });

  it('asks for the client while the connector is set up', async () => {
    const { server } = open(`/new?connector=${signedIn.id}`, signedOut);
    server.on(CHECK, () => Response.json({ kind: 'own_application' }));
    expect(await screen.findByRole('textbox', { name: 'Client ID' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });
});

describe('adding one', () => {
  const proceed = () => screen.getByRole('button', { name: 'Continue' });

  it('asks who connects, after the address has been looked at', async () => {
    const { server, user, container } = open('/new', withStatus('signed_out'));
    server
      .on(CHECK, () => Response.json({ kind: 'sign_in' }))
      .on(`POST ${API}`, () => Response.json(withStatus('signed_out'), { status: 201 }));
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    await user.type(
      await screen.findByRole('textbox', { name: 'Address' }),
      'https://sketches.example.test/mcp',
    );
    await user.click(screen.getByRole('button', { name: 'Check the address' }));
    expect(await screen.findByText(/let the harness connect instead/)).toBeVisible();
    expect(server.callsTo(CHECK)[0]?.body).toEqual({ url: 'https://sketches.example.test/mcp' });
    await user.click(screen.getByRole('radio', { name: 'The harness' }));
    await user.click(screen.getByRole('checkbox', { name: 'Codex' }));
    expect(screen.getByRole('checkbox', { name: 'Claude Code' })).toBeDisabled();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(proceed());
    expect(await screen.findByRole('radio', { name: 'OAuth' })).toBeChecked();
    expect(screen.queryByRole('radio', { name: 'Bearer token' })).toBeNull();
    await user.click(proceed());
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Sketches');
    await user.click(screen.getByRole('button', { name: 'Create connector' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Sign in to Sketchbook' })).toBeVisible();
    expect(server.callsTo(`POST ${API}`)[0]?.body).toMatchObject({
      harnesses: ['claude-code'],
      auth: 'oauth',
      credentialMode: 'per_user',
      url: 'https://sketches.example.test/mcp',
    });
    expect(screen.getByRole('button', { name: 'Start' })).toBeVisible();
  });

  it('is not offered where the organization has not turned it on', async () => {
    const { server, user } = open('/new');
    server.on(CONNECTORS, () => Response.json({ ...listConnectors([]), offeredHarnesses: [] }));
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    await screen.findByRole('textbox', { name: 'Address' });
    expect(screen.queryByRole('radio', { name: 'The harness' })).toBeNull();
  });
});
