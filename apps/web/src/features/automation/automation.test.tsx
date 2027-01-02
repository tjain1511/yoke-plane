import type { Me, Role } from '@yoke/contracts';
import type { QueryClient } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountPools,
  apiTokens,
  eventDeliveries,
  eventSubscriptions,
  SUBSCRIPTION_IDS,
  webhookDeliveries,
  webhookEndpoints,
  WEBHOOK_IDS,
} from '../../demo/demo-automation.ts';
import { ME, projects } from '../../demo/demo-data.ts';
import { ACCOUNT_IDS } from '../../demo/demo-settings.ts';
import { apiError, deferred, FakeServer, page, type RecordedCall } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { answerSettings } from '../../testing/settings-answers.ts';
// Loaded before the first test, see `renderApp`.
import './account-pools-page.tsx';
import './event-subscription-page.tsx';
import './events-page.tsx';
import './new-event-subscription-page.tsx';
import './new-token-page.tsx';
import './new-webhook-page.tsx';
import './tokens-page.tsx';
import './webhook-page.tsx';
import './webhooks-page.tsx';

const PAGES = '/o/acme/settings/automation';
const ORG = '/api/v1/orgs/acme';
const MINE = '/api/v1/me/tokens';
const TOKENS = `${ORG}/tokens`;
const POOLS = `${ORG}/harness-account-pools`;
const WEBHOOKS = `${ORG}/webhooks`;
const SUBSCRIPTIONS = `${ORG}/subscriptions`;
const SECRET = 'synthetic-one-time-secret-0123456789';

const now = Date.now();
const [token] = apiTokens(now);
const [webhook] = webhookEndpoints(now);
const [subscription] = eventSubscriptions(now);
if (!token || !webhook || !subscription) throw new Error('no examples');

const signedInAs = (role: Role): Me => ({
  ...ME,
  activeOrganizationSlug: 'acme',
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});
const policy =
  (enabled: boolean, days = 180) =>
  () =>
    Response.json({
      settings: [
        { key: 'api.tokensEnabled', effective: { value: enabled } },
        { key: 'api.maxTokenLifetimeDays', effective: { value: days } },
      ],
    });

/** Shows a page with the demo's examples behind it, unless a test answers itself. */
function open(path: string, role: Role = 'admin', prepare: (server: FakeServer) => void = () => undefined) {
  const server = answerSettings(new FakeServer(signedInAs(role)))
    .on(`GET ${ORG}/projects`, () => page(projects(now)))
    .on(`GET ${ORG}/settings`, policy(true))
    .on(`GET ${MINE}`, () => page(apiTokens(now).slice(0, 2)))
    .on(`GET ${TOKENS}`, () => page(apiTokens(now)))
    .on(`GET ${POOLS}`, () => page(accountPools(now)))
    .on(`GET ${WEBHOOKS}`, () => page(webhookEndpoints(now)))
    .on(`GET ${WEBHOOKS}/${WEBHOOK_IDS.issues}`, () => Response.json(webhook))
    .on(`GET ${WEBHOOKS}/${WEBHOOK_IDS.issues}/deliveries`, () => page(webhookDeliveries(now)))
    .on(`GET ${SUBSCRIPTIONS}`, () => page(eventSubscriptions(now)))
    .on(`GET ${SUBSCRIPTIONS}/${SUBSCRIPTION_IDS.chat}`, () => Response.json(subscription))
    .on(`GET ${SUBSCRIPTIONS}/${SUBSCRIPTION_IDS.chat}/deliveries`, () => page(eventDeliveries(now)));
  prepare(server);
  return { server, ...renderApp(`${PAGES}${path}`, server) };
}

const heading = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
function nth(elements: HTMLElement[], index: number): HTMLElement {
  const element = elements[index];
  if (!element) throw new Error(`there is no element ${String(index)}`);
  return element;
}
const bodies = (calls: RecordedCall[]) => calls.map(({ body }) => body);
const invalid = (path: string, message: string) =>
  Response.json(
    { error: { code: 'validation_failed', message: 'not valid', details: { fields: [{ path, message }] } } },
    { status: 422 },
  );

/** Everything that outlives the dialog. */
const kept = (queryClient: QueryClient) =>
  JSON.stringify([
    queryClient
      .getQueryCache()
      .getAll()
      .map(({ state, queryKey }) => [state, queryKey]),
    queryClient
      .getMutationCache()
      .getAll()
      .map(({ state }) => state),
    Object.entries(localStorage),
    Object.entries(sessionStorage),
    window.history.state,
    document.body.innerHTML,
    [...document.querySelectorAll('input, textarea')].map((field) => (field as HTMLInputElement).value),
  ]);
const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
afterEach(() => {
  expect(JSON.stringify(logged.map((spy) => spy.mock.calls))).not.toContain(SECRET);
});

/** The dialog shows the secret, warns, and leaves nothing of it. */
async function seeOnce(
  { user, queryClient, router }: ReturnType<typeof open>,
  whileOpen: (dialog: HTMLElement) => void = () => undefined,
) {
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(SECRET)).toBeInTheDocument();
  expect(within(dialog).getByText('Copy it now. It is not shown again.')).toBeInTheDocument();
  whileOpen(dialog);
  expect(await axeViolations(dialog)).toEqual([]);
  const caches = () =>
    JSON.stringify([
      queryClient
        .getQueryCache()
        .getAll()
        .map(({ state }) => state),
      queryClient
        .getMutationCache()
        .getAll()
        .map(({ state }) => state),
      router.state.location,
    ]);
  expect(caches()).not.toContain(SECRET);
  await user.click(within(dialog).getByRole('button', { name: 'I have copied it' }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  expect(caches()).not.toContain(SECRET);
  expect(kept(queryClient)).not.toContain(SECRET);
}

describe('who sees what', () => {
  it('gives a member their own tokens and the pools, and nothing to manage', async () => {
    const { server, container } = open('', 'member');
    await heading('API tokens');
    expect(await screen.findByRole('list', { name: 'Your tokens' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Tokens of the organization' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create service token' })).not.toBeInTheDocument();
    expect(server.callsTo(`GET ${TOKENS}`)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it.each([
    ['viewer', '/tokens'],
    ['viewer', '/pools'],
    ['member', '/tokens/new?kind=service'],
    ['member', '/webhooks'],
    ['member', '/webhooks/new'],
    ['member', `/webhooks/${WEBHOOK_IDS.issues}`],
    ['member', '/events'],
    ['member', '/events/new'],
    ['member', `/events/${SUBSCRIPTION_IDS.chat}`],
  ] as const)('is closed to a %s at %s', async (role, path) => {
    const { server, container } = open(path, role);
    expect(await screen.findByRole('heading', { name: "You don't have permission" })).toBeInTheDocument();
    expect(server.calls.filter(({ route }) => /tokens|pools|webhooks|subscriptions/.test(route))).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('shows a member pools without a way to change them', async () => {
    open('/pools', 'member');
    expect(await screen.findByRole('list', { name: 'Account pools' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create|Edit|Remove/ })).not.toBeInTheDocument();
  });
});

describe('API tokens', () => {
  it('shows a placeholder, then what each token may do', async () => {
    const answer = deferred<Response>();
    const { container, user } = open('/tokens', 'admin', (server) =>
      server.on(`GET ${MINE}`, () => answer.promise),
    );
    expect((await screen.findAllByText('Loading the page')).length).toBeGreaterThan(0);
    answer.resolve(page(apiTokens(now).slice(0, 2)));
    const mine = within(await screen.findByRole('list', { name: 'Your tokens' }));
    expect(mine.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      expect.stringMatching(/My laptop.*Active.*Personal.*yk_demo4f1aa1f4….*List projects.*All projects/),
    ]);
    const theirs = within(await screen.findByRole('list', { name: 'Tokens of the organization' }));
    expect(theirs.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      expect.stringMatching(/Build server.*Service.*Role: member.*Website only.*Ada Lovelace/),
      expect.stringMatching(/Usage report.*Role: admin.*a former member.*Last used: Never/),
      expect.stringMatching(/Notebook.*Personal.*Grace Hopper/),
    ]);
    await user.click(nth(screen.getAllByRole('button', { name: 'Show 1 expired or revoked' }), 0));
    expect(mine.getByText('Expired', { selector: 'span' })).toBeInTheDocument();
    expect(mine.queryByRole('button', { name: 'Revoke Old script' })).not.toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('gives examples with the address of this page and never a token', async () => {
    const { container } = open('/tokens', 'member');
    await heading('API tokens');
    expect(container).toHaveTextContent(`${window.location.origin}/api/v1/orgs/acme/projects`);
    expect(container).toHaveTextContent(`${window.location.origin}/mcp/v1/manage`);
    expect(container).toHaveTextContent('TOKEN=yk_…');
  });

  it('explains when tokens are turned off, and offers none', async () => {
    const { container } = open('/tokens', 'admin', (server) =>
      server.on(`GET ${ORG}/settings`, policy(false)),
    );
    expect(await screen.findByText('API tokens are turned off here')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: /Create .* token/ })).not.toBeInTheDocument();
    });
    expect(await screen.findByRole('list', { name: 'Your tokens' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('creates a personal token, shows it once and keeps it nowhere', async () => {
    const opened = open('/tokens/new', 'member', (server) =>
      server.on(`POST ${MINE}`, () => Response.json({ ...token, token: SECRET }, { status: 201 })),
    );
    const { user, server, router, container } = opened;
    await heading('Create a personal token');
    expect(await screen.findByRole('checkbox', { name: 'Read the audit log' })).toBeDisabled();
    expect(screen.getAllByText('(needs the admin role)')).toHaveLength(4);
    expect(await axeViolations(container)).toEqual([]);

    await user.click(button('Create token'));
    expect(screen.getByText('Enter a name.')).toBeInTheDocument();
    expect(screen.getByText('Choose at least one.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
    expect(server.callsTo(`POST ${MINE}`)).toEqual([]);

    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'My laptop');
    await user.click(button('Choose what it takes to run sessions'));
    await user.click(screen.getByRole('checkbox', { name: 'End sessions' }));
    await user.click(button('Create token'));
    await seeOnce(opened);
    expect(bodies(server.callsTo(`POST ${MINE}`))).toEqual([
      {
        organizationId: ME.organizations[0]?.id,
        name: 'My laptop',
        scopes: ['project.read', 'session.read_own', 'session.create', 'session.message'],
        expiresInDays: 90,
      },
    ]);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`${PAGES}/tokens`);
    });
    expect(JSON.stringify(router.state.location)).not.toContain(SECRET);
  });

  it('leaves out scopes that the role or the project of a service token forbids', async () => {
    const opened = open('/tokens/new?kind=service', 'admin', (server) =>
      server.on(`POST ${TOKENS}`, () => Response.json({ ...token, token: SECRET }, { status: 201 })),
    );
    const { user, server } = opened;
    await heading('Create a service token');
    await user.click(await screen.findByRole('radio', { name: 'Admin' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Reports');
    await user.click(screen.getByRole('checkbox', { name: 'Read usage' }));
    await user.click(screen.getByRole('checkbox', { name: 'List projects' }));
    await user.click(screen.getByRole('combobox', { name: 'Project' }));
    await user.click(await screen.findByRole('option', { name: 'Website' }));
    expect(screen.getByRole('checkbox', { name: 'Read usage' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Read usage' })).not.toBeChecked();
    await user.click(button('Create token'));
    await seeOnce(opened);
    expect(bodies(server.callsTo(`POST ${TOKENS}`))).toMatchObject([
      { role: 'admin', scopes: ['project.read'], projectId: projects(now)[0]?.id },
    ]);
  });

  it('holds the lifetime to what the organization allows, also when the API knows better', async () => {
    const { user, server } = open('/tokens/new', 'member', (fake) =>
      fake.on(`GET ${ORG}/settings`, policy(true, 30)).on(`POST ${MINE}`, () =>
        Response.json(
          {
            error: {
              code: 'not_allowed_by_policy',
              message: 'a token can be valid for at most 7 days',
              details: { limit: 7 },
            },
          },
          { status: 403 },
        ),
      ),
    );
    const days = await screen.findByRole('textbox', { name: 'Expires after (days)' });
    expect(days).toHaveValue('30');
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'x');
    await user.click(screen.getByRole('checkbox', { name: 'List projects' }));
    await user.clear(days);
    await user.type(days, '31');
    await user.click(button('Create token'));
    expect(days).toHaveAccessibleDescription(/Enter a whole number from 1 to 30\./);
    expect(server.callsTo(`POST ${MINE}`)).toEqual([]);
    await user.clear(days);
    await user.type(days, '20');
    await user.click(button('Create token'));
    await waitFor(() => {
      expect(days).toHaveAccessibleDescription(/at most 7 days\./);
    });
  });

  it('says that revoking a service token ends its sessions, and keeps the dialog when it fails', async () => {
    let refuse = true;
    const { user, server } = open('/tokens', 'admin', (fake) =>
      fake.on(`DELETE ${TOKENS}/${apiTokens(now)[2]?.id ?? ''}`, () =>
        refuse ? apiError(403, 'forbidden', 'Your role changed.') : Response.json({ ...token }),
      ),
    );
    await user.click(await screen.findByRole('button', { name: 'Revoke Build server' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(/all its running sessions end/);
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }));
    expect(await within(dialog).findByText('Your role changed.')).toBeInTheDocument();
    refuse = false;
    const before = server.callsTo(`GET ${TOKENS}`).length;
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(server.callsTo(`GET ${TOKENS}`).length).toBeGreaterThan(before);
  });
});

describe('account pools', () => {
  it('shows who is in use, who rests and why', async () => {
    const { container } = open('/pools');
    const accounts = within(await screen.findByRole('list', { name: 'Accounts of Claude keys' }));
    expect(accounts.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      expect.stringMatching(/Acme shared key.*Ready.*2 of 5 sessions in use/),
      expect.stringMatching(/Resting.*1 of 5.*Resting until .+, because its vendor reported a limit/),
      expect.stringMatching(/At its limit.*5 of 5 sessions in use/),
    ]);
    expect(screen.getByText('No session can start with this pool now')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('creates one with shared accounts that have a key, and shows a taken name at the field', async () => {
    const { user, server } = open('/pools', 'admin', (fake) =>
      fake
        .on(`GET ${POOLS}`, () => page([]))
        .on(`POST ${POOLS}`, () => apiError(409, 'conflict', 'a pool with this name already exists')),
    );
    expect(await screen.findByRole('heading', { name: 'No account pool yet' })).toBeInTheDocument();
    await user.click(nth(screen.getAllByRole('button', { name: 'Create pool' }), 0));
    const dialog = await screen.findByRole('dialog');
    const name = await within(dialog).findByRole('textbox', { name: 'Name' });
    expect(within(dialog).queryByRole('checkbox', { name: 'My Claude plan' })).not.toBeInTheDocument();
    expect(await axeViolations(dialog)).toEqual([]);
    await user.type(name, 'Keys');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Acme shared key' }));
    await user.click(within(dialog).getByRole('button', { name: 'Create pool' }));
    await waitFor(() => {
      expect(name).toHaveAccessibleDescription(/already exists/);
    });
    const [call] = server.callsTo(`POST ${POOLS}`);
    expect(call?.headers.get('idempotency-key')).toBeTruthy();
    expect(call?.body).toEqual({
      name: 'Keys',
      harness: 'claude-code',
      accountIds: [ACCOUNT_IDS.shared],
      maxSessionsPerAccount: 5,
    });
  });
});

describe('webhooks', () => {
  it('previews the message, and shows path and secret once', async () => {
    const opened = open('/webhooks/new', 'admin', (server) =>
      server.on(`POST ${WEBHOOKS}`, () => Response.json({ ...webhook, secret: SECRET }, { status: 201 })),
    );
    const { user, server, router, container } = opened;
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'New issues');
    await user.click(screen.getByRole('combobox', { name: 'Project' }));
    await user.click(await screen.findByRole('option', { name: 'Website' }));
    await user.click(screen.getByRole('combobox', { name: 'Harness' }));
    await user.click(await screen.findByRole('option', { name: 'Claude Code' }));
    await user.click(button('Create webhook'));
    expect(screen.getByRole('combobox', { name: 'Harness account or pool' })).toHaveAccessibleDescription(
      /Choose an account or a pool\./,
    );
    await user.click(screen.getByRole('combobox', { name: 'Harness account or pool' }));
    expect(screen.queryByRole('option', { name: /My Claude plan/ })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('option', { name: 'Claude keys (3 accounts)' }));

    await user.click(screen.getByRole('textbox', { name: 'Message template' }));
    await user.paste('Issue {{issue.number}}: {{issue.title}} {{issue.author}}');
    const preview = within(screen.getByRole('group', { name: 'Preview' }));
    expect(preview.getByText(/Issue 7: It is broken/)).toBeInTheDocument();
    expect(preview.getByText(/left empty:/)).toHaveTextContent('issue.author');
    await user.click(screen.getByRole('radio', { name: 'One session for every key' }));
    await user.type(screen.getByRole('textbox', { name: 'Path of the key' }), 'issue.number');
    expect(screen.getByText('In the sample the key is “7”.')).toBeInTheDocument();
    expect(screen.getByText('The text of a payload comes from outside')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);

    await user.click(button('Create webhook'));
    await seeOnce(opened, (dialog) => {
      expect(dialog).toHaveTextContent(`${window.location.origin}${webhook.path}`);
    });
    expect(bodies(server.callsTo(`POST ${WEBHOOKS}`))).toMatchObject([
      {
        harnessAccountPoolId: accountPools(now)[0]?.id,
        harnessAccountId: null,
        mode: 'message_to_session_by_key',
        conversationKeyPath: 'issue.number',
      },
    ]);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`${PAGES}/webhooks/${webhook.id}`);
    });
  });

  it('shows what came, why it was refused and what to do', async () => {
    const { container } = open(`/webhooks/${WEBHOOK_IDS.issues}`);
    const rows = within(await screen.findByRole('list', { name: 'Deliveries' })).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent(/Accepted.*Came again once, and started nothing/);
    expect(rows[1]).toHaveTextContent(/Refused.*No account of this pool.*It can work when it is sent again/);
    expect(rows[2]).toHaveTextContent(/This connector is disabled.*Sending it again does not help/);
    expect(within(nth(rows, 0)).getByRole('link')).toHaveAttribute(
      'href',
      `/o/acme/sessions/${webhookDeliveries(now)[0]?.sessionId ?? ''}`,
    );
    expect(container).toHaveTextContent('X-Hub-Signature-256: sha256=$SIGNATURE');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('rotates the secret and shows the new one once', async () => {
    const opened = open(`/webhooks/${WEBHOOK_IDS.issues}`, 'admin', (server) =>
      server.on(`POST ${WEBHOOKS}/${WEBHOOK_IDS.issues}/rotate-secret`, () =>
        Response.json({ ...webhook, secret: SECRET }),
      ),
    );
    await opened.user.click(await screen.findByRole('button', { name: 'Rotate secret' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent(/The present one works for another day/);
    await opened.user.click(within(confirm).getByRole('button', { name: 'Rotate' }));
    await seeOnce(opened, (dialog) => {
      expect(dialog).toHaveTextContent(/The old one works until/);
    });
  });

  it('changes one without touching its project, harness, signature or state', async () => {
    const path = `${WEBHOOKS}/${WEBHOOK_IDS.issues}`;
    const { user, server } = open(`/webhooks/${WEBHOOK_IDS.issues}`, 'admin', (fake) =>
      fake.on(`PATCH ${path}`, ({ body }) => Response.json({ ...webhook, ...(body as object) })),
    );
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'All issues');
    await user.click(button('Save'));
    expect(await heading(/All issues/)).toBeInTheDocument();
    const [change] = bodies(server.callsTo(`PATCH ${path}`)) as object[];
    expect(change).toMatchObject({ name: 'All issues' });
    for (const field of ['projectId', 'harness', 'signatureScheme', 'enabled', 'secret']) {
      expect(change).not.toHaveProperty(field);
    }
  });
});

describe('event subscriptions', () => {
  it('shows what the API says about the address, then the secret once', async () => {
    let refuse = true;
    const opened = open('/events/new', 'admin', (server) =>
      server.on(`POST ${SUBSCRIPTIONS}`, () =>
        refuse
          ? invalid('url', 'must start with https:// and be a public address')
          : Response.json({ ...subscription, secret: SECRET }, { status: 201 }),
      ),
    );
    const { user, server, container } = opened;
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Chat');
    const url = screen.getByRole('textbox', { name: 'URL' });
    await user.type(url, 'http://10.0.0.1/x');
    await user.click(screen.getByRole('checkbox', { name: 'turn.failed' }));
    await user.click(screen.getByRole('switch', { name: 'Include content' }));
    expect(screen.getByText('Parts of conversations leave this installation')).toBeInTheDocument();
    await user.click(button('Create subscription'));
    await waitFor(() => {
      expect(url).toHaveAccessibleDescription(/Must start with https:\/\/ and be a public address\./);
    });
    expect(url).toHaveFocus();
    expect(await axeViolations(container)).toEqual([]);
    refuse = false;
    await user.clear(url);
    await user.type(url, 'https://example.com/x');
    expect(url).not.toHaveAccessibleDescription(/public address/);
    await user.click(button('Create subscription'));
    await seeOnce(opened);
    expect(bodies(server.callsTo(`POST ${SUBSCRIPTIONS}`))[1]).toEqual({
      name: 'Chat',
      url: 'https://example.com/x',
      eventTypes: ['turn.failed'],
      projectId: null,
      includeContent: true,
      enabled: true,
    });
  });

  it('sends a delivery again, except one that is still being sent', async () => {
    const [waiting, , , failed] = eventDeliveries(now);
    if (!waiting || !failed) throw new Error('no examples');
    const again = `POST ${SUBSCRIPTIONS}/${SUBSCRIPTION_IDS.chat}/deliveries/${failed.id}/redeliver`;
    const { user, server, container } = open(`/events/${SUBSCRIPTION_IDS.chat}`, 'admin', (fake) =>
      fake.on(again, () => Response.json({ ...failed, status: 'pending' }, { status: 202 })),
    );
    const rows = within(await screen.findByRole('list', { name: 'Deliveries' })).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent(/Waiting.*3 attempts.*Last answer: status 503.*Next attempt/);
    expect(within(nth(rows, 0)).getByRole('button')).toBeDisabled();
    expect(rows[3]).toHaveTextContent(/Failed.*did not answer in time.*10 attempts.*No answer/);
    expect(await axeViolations(container)).toEqual([]);
    await user.click(within(nth(rows, 3)).getByRole('button'));
    expect(await screen.findByText('It is being sent again')).toBeInTheDocument();
    expect(server.callsTo(again)).toHaveLength(1);
  });

  it('says when it was disabled after failures, and enables it', async () => {
    const path = `${SUBSCRIPTIONS}/${SUBSCRIPTION_IDS.chat}`;
    const broken = { ...subscription, enabled: false, disabledReason: 'failures', consecutiveFailures: 20 };
    const { user, server } = open(`/events/${SUBSCRIPTION_IDS.chat}`, 'admin', (fake) =>
      fake
        .on(`GET ${path}`, () => Response.json(broken))
        .on(`PATCH ${path}`, () => Response.json(subscription)),
    );
    expect(await screen.findByText('Disabled automatically after repeated failures')).toBeInTheDocument();
    await user.click(button('Enable'));
    await waitFor(() => {
      expect(screen.queryByText('Disabled automatically after repeated failures')).not.toBeInTheDocument();
    });
    expect(bodies(server.callsTo(`PATCH ${path}`))).toEqual([{ enabled: true }]);
  });
});

describe('failures', () => {
  it.each([
    ['/tokens', `GET ${MINE}`, 'Your tokens could not be loaded'],
    ['/pools', `GET ${POOLS}`, 'The account pools could not be loaded'],
    ['/webhooks', `GET ${WEBHOOKS}`, 'The webhooks could not be loaded'],
    ['/events', `GET ${SUBSCRIPTIONS}`, 'The subscriptions could not be loaded'],
  ])('explains one at %s and tries again', async (path, route, title) => {
    const { user, server, container } = open(path, 'admin', (fake) =>
      fake.on(route, () => apiError(500, 'internal', 'The database is resting.')),
    );
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    server.on(route, () => page([]));
    await user.click(button('Try again'));
    await waitFor(() => {
      expect(screen.queryByText(title)).not.toBeInTheDocument();
    });
  });

  it.each([
    [`/webhooks/${WEBHOOK_IDS.builds}`, `GET ${WEBHOOKS}/${WEBHOOK_IDS.builds}`, 'Webhook not found'],
    [
      `/events/${SUBSCRIPTION_IDS.broken}`,
      `GET ${SUBSCRIPTIONS}/${SUBSCRIPTION_IDS.broken}`,
      'Subscription not found',
    ],
  ])('says when there is nothing at %s', async (path, route, title) => {
    open(path, 'admin', (server) => server.on(route, () => apiError(404, 'not_found')));
    expect(await heading(title)).toBeInTheDocument();
  });
});
