import type { ConnectorDetail, Me, Role } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { CONNECTOR_IDS, connectorDetails } from '../../demo/demo-connectors.ts';
import { ME } from '../../demo/demo-data.ts';
import { apiError, FakeServer } from '../../testing/fake-server.ts';
import { kept } from '../../testing/kept.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { answerSettings } from '../../testing/settings-answers.ts';
// Loaded before the first test, see `renderApp`.
import './connector-page.tsx';
import './connectors-page.tsx';
import './new-connector-page.tsx';

const PAGES = '/o/acme/settings/connectors';
const API = '/api/v1/orgs/acme/connectors';
const SECRET = 'synthetic-client-secret-0123456789';
const AUTHORIZE = 'https://sign-in.example.test/authorize?scope=files.read&state=one-time';
const REDIRECT = `${location.origin}/oauth/connectors/callback`;

const signedInAs = (role: Role): Me => ({
  ...ME,
  activeOrganizationSlug: 'acme',
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});
const details = connectorDetails(Date.now());
const find = (id: string): ConnectorDetail => {
  const found = details.find((connector) => connector.id === id);
  if (!found) throw new Error('no example');
  return found;
};
const crm = find(CONNECTOR_IDS.crm);
const design = find(CONNECTOR_IDS.design);
const calendar = find(CONNECTOR_IDS.calendar);

function open(path: string, connector: ConnectorDetail, role: Role = 'member') {
  const manageable = role === 'admin';
  const server = answerSettings(new FakeServer(signedInAs(role)), {
    connectors: [{ ...connector, manageable }],
  });
  server.on(`GET ${API}/${connector.id}`, () => Response.json({ ...connector, manageable }));
  return { server, ...renderApp(`${PAGES}${path}`, server) };
}
const starts = (expiresInMs = 600_000) =>
  Response.json({ authorizationUrl: AUTHORIZE, expiresAt: new Date(Date.now() + expiresInMs).toISOString() });
const refusal = (reason: string) =>
  Response.json(
    { error: { code: 'connector_sign_in_failed', message: 'the sign-in cannot start', details: { reason } } },
    { status: 422 },
  );
const button = (name: string) => screen.getByRole('button', { name });
const heading = (name: string | RegExp, level = 1) => screen.findByRole('heading', { level, name });

describe('the sign-in on the page of a connector', () => {
  const START = `POST ${API}/${calendar.id}/oauth/start`;

  it('leaves for the server, and keeps its one-time address nowhere', async () => {
    const { server, user, leaveTo, container, queryClient } = open(`/${calendar.id}`, calendar);
    server.on(START, () => starts());
    await heading(/^Team calendar/);
    expect(screen.getByLabelText('Your sign-in')).toHaveTextContent('Not signed in');
    // How the platform introduces itself is for those who manage the connector.
    expect(screen.queryByRole('heading', { name: 'OAuth client' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(button('Sign in'));
    await waitFor(() => {
      expect(leaveTo).toHaveBeenCalledWith(AUTHORIZE);
    });
    expect(kept(queryClient)).not.toContain('one-time');
  });

  it('says why it could not start', async () => {
    const { server, user, leaveTo } = open(`/${calendar.id}`, calendar);
    server.on(START, () => refusal('unreachable'));
    await heading(/^Team calendar/);
    await user.click(button('Sign in'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The server did not answer');
    expect(leaveTo).not.toHaveBeenCalled();
  });

  it('never goes to an address that is not one of the web', async () => {
    const { server, user, leaveTo } = open(`/${calendar.id}`, calendar);
    server.on(START, () =>
      Response.json({ authorizationUrl: 'javascript:alert(1)', expiresAt: new Date().toISOString() }),
    );
    await heading(/^Team calendar/);
    await user.click(button('Sign in'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The sign-in could not start');
    expect(leaveTo).not.toHaveBeenCalled();
  });

  it('ends after a confirmation', async () => {
    const { server, user, container } = open(`/${design.id}`, design);
    const SIGN_OUT = `DELETE ${API}/${design.id}/credential`;
    server.on(SIGN_OUT, () =>
      Response.json({
        ...design,
        credential: null,
        needsCredential: true,
        oauth: { ...design.oauth, status: 'signed_out' },
      }),
    );
    await heading(/^Design files/);
    expect(screen.getByLabelText('Your sign-in')).toHaveTextContent(
      /Signed in.*Signed in athttps:\/\/design\.example\.test/,
    );
    await user.click(button('Sign out'));
    const dialog = await screen.findByRole('alertdialog', { name: 'Sign out of Design files?' });
    expect(await axeViolations(container)).toEqual([]);
    expect(server.callsTo(SIGN_OUT)).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(server.callsTo(SIGN_OUT)).toHaveLength(1);
  });

  it('leaves the one of the organization to administrators', async () => {
    open(`/${crm.id}`, crm);
    await heading(/^Customer database/);
    expect(screen.getByRole('alert')).toHaveTextContent('A new sign-in is needed');
    expect(screen.getByText('Administrators sign in for everybody.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Sign (in|out)/ })).toBeNull();
  });
});

describe('coming back from a sign-in', () => {
  it.each([
    ['signIn=success', 'You are signed in'],
    ['signIn=denied&reason=access_denied', 'You did not allow the access'],
    ['signIn=failed&reason=issuer_mismatch', 'Another server answered than expected'],
    ['signIn=failed&reason=%3Cscript%3E', 'The sign-in did not work'],
  ])('shows what %s means once, and takes it out of the address', async (query, title) => {
    const { router, container } = open(`/${design.id}?${query}`, design);
    expect(await screen.findByText(title)).toBeInTheDocument();
    await heading(/^Design files/);
    await waitFor(() => {
      expect(router.state.location.href).toBe(`${PAGES}/${design.id}`);
    });
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('shows nothing for anything else in the address', async () => {
    open(`/${design.id}?signIn=maybe`, design);
    await heading(/^Design files/);
    expect(screen.queryByText('You are signed in')).toBeNull();
  });

  it('claims no success when nobody is signed in', async () => {
    open(`/${calendar.id}?signIn=success`, calendar);
    await heading(/^Team calendar/);
    expect(screen.queryByText('You are signed in')).toBeNull();
  });

  it('goes on with the setup that led to it', async () => {
    const signedIn: ConnectorDetail = { ...calendar, ...design, id: calendar.id, tools: [] };
    signedIn.discovery = { ...signedIn.discovery, toolCount: 0, refreshedAt: null };
    const { router } = open(`/${calendar.id}?signIn=success`, signedIn, 'admin');
    expect(await heading(/^Ask .* for its tools$/, 2)).toBeInTheDocument();
    expect(screen.getByText('You are signed in')).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ connector: calendar.id });
  });

  it.each([true, false])('explains it on the start page too (signed in: %s)', async (known) => {
    const server = answerSettings(new FakeServer(known ? undefined : null));
    const { user, container, router } = renderApp('/?signIn=failed&reason=wrong_user', server);
    expect(await heading('The sign-in belongs to another person')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('link', { name: 'Continue to Yoke Plane' }));
    await waitFor(() => {
      expect(router.state.location.search).not.toHaveProperty('signIn');
    });
    expect(screen.queryByText('The sign-in belongs to another person')).toBeNull();
  });
});

describe('the setup with OAuth', () => {
  const START = `POST ${API}/${calendar.id}/oauth/start`;
  const path = `/new?connector=${calendar.id}`;

  it('is offered only for a server with an address', async () => {
    const { user } = open('/new', calendar, 'admin');
    await user.click(await screen.findByRole('radio', { name: 'Everyone in the organization' }));
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('radio', { name: 'Command on the gateway' }));
    await user.type(screen.getByRole('textbox', { name: 'Command' }), 'node');
    await user.click(button('Continue'));
    await heading('How does it sign in?', 2);
    expect(screen.queryByRole('radio', { name: 'OAuth' })).toBeNull();
  });

  it('shows what the server supports before anybody leaves for it', async () => {
    const { server, user, leaveTo, container } = open(path, calendar);
    server.on(START, () => starts());
    expect(await heading('Sign in to Team calendar', 2)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(button('Check the server'));
    const found = await screen.findByLabelText('What the server supports');
    expect(found).toHaveTextContent(/You sign in atsign-in\.example\.test.*Registered.*files\.read/);
    expect(leaveTo).not.toHaveBeenCalled();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(button('Sign in'));
    expect(leaveTo).toHaveBeenCalledWith(AUTHORIZE);
    expect(server.callsTo(START)).toHaveLength(1);
  });

  it('asks for a new address when the one it got has run out', async () => {
    const { server, user, leaveTo } = open(path, calendar);
    server.on(START, () => starts(-1));
    await heading('Sign in to Team calendar', 2);
    await user.click(button('Check the server'));
    await screen.findByLabelText('What the server supports');
    await user.click(button('Sign in'));
    await waitFor(() => {
      expect(leaveTo).toHaveBeenCalledWith(AUTHORIZE);
    });
    expect(server.callsTo(START)).toHaveLength(2);
  });

  it('asks an admin for a client when the server registers nobody, and keeps its secret nowhere', async () => {
    const PUT = `PUT ${API}/${calendar.id}/oauth`;
    const { server, user, container, queryClient } = open(path, calendar, 'admin');
    let entered = false;
    server
      .on(START, () => (entered ? starts() : refusal('client_required')))
      .on(PUT, () => {
        entered = true;
        const client = { clientId: 'yoke', source: 'entered', hasSecret: true, callbackPort: null };
        return Response.json({ ...calendar, oauth: { ...calendar.oauth, client } });
      });
    await heading('Sign in to Team calendar', 2);
    await user.click(button('Check the server'));
    expect(await screen.findByText('The server needs a client ID')).toBeInTheDocument();
    expect(screen.getByText(REDIRECT)).toBeInTheDocument();
    await user.click(button('Save and check again'));
    expect(screen.getByRole('textbox', { name: 'Client ID' })).toHaveAccessibleDescription(
      'Enter the client ID.',
    );
    expect(await axeViolations(container)).toEqual([]);
    await user.type(screen.getByRole('textbox', { name: 'Client ID' }), 'yoke');
    await user.type(screen.getByLabelText('Client secret'), SECRET);
    await user.type(screen.getByRole('textbox', { name: 'Scopes' }), 'files.read  files.write');
    await user.click(button('Save and check again'));
    await screen.findByLabelText('What the server supports');
    expect(server.callsTo(PUT).map(({ body }) => body)).toEqual([
      { client: { clientId: 'yoke', clientSecret: SECRET }, scopes: ['files.read', 'files.write'] },
    ]);
    expect(kept(queryClient)).not.toContain(SECRET);
  });

  it('tells a member that somebody else has to enter the client', async () => {
    const { server, user } = open(path, calendar);
    server.on(START, () => refusal('client_required'));
    await heading('Sign in to Team calendar', 2);
    await user.click(button('Check the server'));
    expect(await screen.findByRole('alert')).toHaveTextContent('A client ID is needed first');
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('the client of a connector', () => {
  const PUT = `PUT ${API}/${crm.id}/oauth`;

  it('keeps its stored secret when only the scopes change', async () => {
    const { server, user, container } = open(`/${crm.id}`, crm, 'admin');
    server.on(PUT, () => Response.json(crm));
    await heading(/^Customer database/);
    expect(screen.getByLabelText('OAuth client')).toHaveTextContent(/yoke-acme-7f31.*Entered.*Stored/);
    await user.click(button('Change client'));
    const dialog = within(await screen.findByRole('dialog', { name: /^OAuth client of/ }));
    expect(dialog.getByLabelText('Client secret')).toHaveValue('');
    expect(dialog.getByLabelText('Client secret')).toHaveAccessibleDescription(/keep the stored one/);
    expect(await axeViolations(container)).toEqual([]);
    await user.clear(dialog.getByRole('textbox', { name: 'Scopes' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(server.callsTo(PUT)[0]?.body).toEqual({ client: { clientId: 'yoke-acme-7f31' }, scopes: [] });
  });

  it('can be left to the server, and shows a refusal', async () => {
    const { server, user } = open(`/${crm.id}`, crm, 'admin');
    server.on(PUT, () => apiError(500, 'internal', 'The database is resting.'));
    await heading(/^Customer database/);
    await user.click(button('Change client'));
    const dialog = within(await screen.findByRole('dialog', { name: /^OAuth client of/ }));
    await user.click(dialog.getByRole('radio', { name: 'Register automatically' }));
    expect(dialog.queryByLabelText('Client secret')).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('The database is resting.');
    expect(server.callsTo(PUT)[0]?.body).toEqual({ client: null, scopes: ['customers.read'] });
  });
});
