import type { GitAccountView, GitAppView, GitHostView, Me, Role, SessionRepository } from '@yoke/contracts';
import { act, screen, waitFor, within } from '@testing-library/react';
import { axeViolations, setWindowWidth } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { listed, ME, projects, sessions } from '../../demo/demo-data.ts';
import {
  createDemoGit,
  GIT_ACCOUNT_IDS,
  gitAccount,
  gitApp,
  gitHost,
  gitRepositories,
} from '../../demo/demo-git.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { kept } from '../../testing/kept.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { openTab } from '../../testing/session-panel.ts';
import { answerSettings } from '../../testing/settings-answers.ts';
import { snapshotOf } from '../../testing/snapshot.ts';
// Loaded before the first test, see `renderApp`.
import '../chat/session-page.tsx';
import '../new-chat/new-chat-page.tsx';
import './git-page.tsx';

const ORG = '/api/v1/orgs/acme';
const GIT = `${ORG}/git`;
const now = Date.now();
const TOKEN = 'github_pat_synthetic0123456789';
const SECRET = 'synthetic-client-secret-0123456789';

const signedInAs = (role: Role): Me => ({
  ...ME,
  activeOrganizationSlug: 'acme',
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});

function answers({
  role = 'member',
  host = {},
  accounts = [gitAccount(now)],
  app = gitApp(now),
}: {
  role?: Role;
  host?: Partial<GitHostView>;
  accounts?: GitAccountView[];
  app?: GitAppView;
} = {}) {
  return answerSettings(new FakeServer(signedInAs(role)))
    .on(`GET ${GIT}/hosts`, () => page([gitHost(host)]))
    .on(`GET ${GIT}/accounts`, () => page(accounts))
    .on(`GET ${GIT}/apps/github`, () => Response.json(app))
    .on(`GET ${ORG}/projects`, () => page(projects(now)))
    .on(`GET ${ORG}/sessions`, () => page([]))
    .on(`GET ${ORG}/session-defaults`, () => apiError(500, 'internal'));
}
const refusal = (code: 'git_host_failed' | 'git_account_required', reason: string) =>
  Response.json({ error: { code, message: 'refused', details: { reason } } }, { status: 422 });
const PAGE = '/o/acme/settings/git';
const button = (name: string | RegExp) => screen.findByRole('button', { name });

describe('the page of git accounts', () => {
  it('leaves for GitHub to connect, and says how it went when the browser comes back', async () => {
    const server = answers({ accounts: [] });
    const AUTHORIZE = 'https://github.com/login/oauth/authorize?state=one-time';
    server.on(`POST ${GIT}/accounts/oauth/start`, () =>
      Response.json({ authorizationUrl: AUTHORIZE, expiresAt: new Date(now + 600_000).toISOString() }),
    );
    const { user, leaveTo, queryClient, container } = renderApp(PAGE, server);
    expect(await screen.findByText('No account is connected yet.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(await button('Connect GitHub'));
    await waitFor(() => {
      expect(leaveTo).toHaveBeenCalledWith(AUTHORIZE);
    });
    expect(kept(queryClient)).not.toContain('one-time');
    // What administrators see is not asked for.
    expect(server.callsTo(`GET ${GIT}/apps/github`)).toEqual([]);
  });

  it.each([
    ['?connect=success', 'Your git account is connected'],
    ['?connect=denied&reason=access_denied', 'You did not allow the access'],
    ['?connect=failed&reason=app_refused', 'The git host does not accept the App'],
    ['?connect=failed&reason=unheard_of', 'This did not work'],
  ])('reads %s', async (search, title) => {
    renderApp(`${PAGE}${search}`, answers());
    expect(await screen.findByText(title)).toBeInTheDocument();
  });

  it('says it on a page of its own when nobody knows where the browser belongs', async () => {
    renderApp('/?connect=failed&reason=wrong_user', answers());
    expect(
      await screen.findByRole('heading', { name: 'This belongs to another person' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/^This was about a git account\./)).toBeInTheDocument();
  });

  it('takes a token, explains a refusal, and keeps it nowhere', async () => {
    const server = answers({ accounts: [], host: { appAvailable: false, installUrl: null } });
    let accepts = false;
    const account = gitAccount(now, { auth: 'token', login: 'octo-token' });
    server.on(`GET ${GIT}/accounts`, () => page(accepts ? [account] : []));
    server.on(`POST ${GIT}/accounts`, () =>
      accepts ? Response.json(account, { status: 201 }) : refusal('git_host_failed', 'token_kind'),
    );
    server.on(`POST ${GIT}/accounts/${account.id}/check`, () =>
      Response.json({
        account,
        repository: 'acme/web',
        missing: ['Pull requests: Read and write'],
        repositories: { total: 1, private: 1, truncated: false },
      }),
    );
    const { user, queryClient } = renderApp(PAGE, server);
    await user.click(await button('Use an access token of GitHub'));
    expect(screen.queryByRole('button', { name: 'Connect GitHub' })).toBeNull();
    const dialog = within(await screen.findByRole('dialog', { name: 'Connect with an access token' }));
    await user.click(dialog.getByRole('button', { name: 'Connect' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Paste the token.');
    await user.type(dialog.getByLabelText(/^Access token/), TOKEN);
    await user.click(dialog.getByRole('button', { name: 'Connect' }));
    expect(await dialog.findByText('This is not the right kind of token')).toBeInTheDocument();
    expect(kept(queryClient)).not.toContain(TOKEN);
    accepts = true;
    await user.type(dialog.getByLabelText(/^Access token/), TOKEN);
    await user.click(dialog.getByRole('button', { name: 'Connect' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(server.callsTo(`POST ${GIT}/accounts`).at(-1)?.body).toEqual({ host: 'github', token: TOKEN });
    expect(kept(queryClient)).not.toContain(TOKEN);
    // What it lacks is said at once, in the words of the host.
    expect(await screen.findByText('The token lacks a permission')).toBeInTheDocument();
    expect(screen.getByText(/“Pull requests: Read and write”\. It reaches 1 repository/)).toBeInTheDocument();
  });

  it('offers to connect again, and disconnects after a confirmation', async () => {
    const server = answers({ accounts: [gitAccount(now, { status: 'reconnect_required' })] });
    const REMOVE = `DELETE ${GIT}/accounts/${GIT_ACCOUNT_IDS.app}`;
    server.on(REMOVE, () => Response.json({}));
    const { user } = renderApp(PAGE, server);
    expect(await button('Reconnect octo-example')).toBeInTheDocument();
    expect(screen.getByText('This account has to be connected again')).toBeInTheDocument();
    await user.click(await button('Disconnect octo-example'));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Disconnect octo-example?' }));
    expect(server.callsTo(REMOVE)).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => {
      expect(server.callsTo(REMOVE)).toHaveLength(1);
    });
  });

  it('says so where the rules turn GitHub off', async () => {
    renderApp(PAGE, answers({ host: { enabled: false } }));
    expect(await screen.findByRole('heading', { name: 'GitHub is turned off' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect GitHub' })).toBeNull();
  });

  it('gives administrators the address to register, the form for the App, and who is connected', async () => {
    const server = answers({
      role: 'admin',
      app: gitApp(now, { app: null }),
      accounts: [gitAccount(now, { login: 'somebody-else' })],
    });
    const PUT = `PUT ${GIT}/apps/github`;
    server.on(PUT, () => Response.json(gitApp(now)));
    const { user, queryClient, container } = renderApp(PAGE, server);
    await user.click(await button('Enter an App'));
    const dialog = within(await screen.findByRole('dialog', { name: 'GitHub App' }));
    expect(dialog.getByText(`${location.origin}/oauth/git/callback`)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await user.type(dialog.getByLabelText(/^Name in the address/), 'Not A Slug');
    await user.type(dialog.getByLabelText(/^Client ID/), 'Iv23synthetic');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Enter the client secret.');
    await user.type(dialog.getByLabelText(/^Client secret/), SECRET);
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByRole('alert')).toHaveTextContent(/small letters/);
    await user.clear(dialog.getByLabelText(/^Name in the address/));
    await user.type(dialog.getByLabelText(/^Name in the address/), 'yoke-example');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(server.callsTo(PUT)[0]?.body).toEqual({
      slug: 'yoke-example',
      clientId: 'Iv23synthetic',
      clientSecret: SECRET,
    });
    expect(kept(queryClient)).not.toContain(SECRET);
    expect(server.calls.some(({ query }) => query.get('owner') === 'all')).toBe(true);
    const people = within(screen.getByRole('table', { name: 'Who is connected' }));
    expect(people.getByText('somebody-else')).toBeInTheDocument();
  });
});

describe('the repository of a new session', () => {
  const open = async (server: FakeServer) => {
    const app = renderApp('/o/acme/new', server);
    // The choices are there.
    await button(/^Compute provider:/);
    return app;
  };
  const composer = () => screen.getByRole('textbox', { name: 'Message' });
  const CREATE = `POST ${ORG}/sessions`;
  const demo = createDemoGit(now);
  const REPOSITORIES = `${GIT}/accounts/${GIT_ACCOUNT_IDS.app}/repositories`;
  const BRANCHES = `${GIT}/accounts/${GIT_ACCOUNT_IDS.app}/branches`;
  const RESOLVE_PATH = `${GIT}/resolve`;
  const RESOLVE = `POST ${RESOLVE_PATH}`;
  const fromDemo =
    (path: string, method = 'GET') =>
    (call: { query: URLSearchParams; body: unknown }) =>
      demo.route(
        method,
        path.replace(`${ORG}/`, '').split('/'),
        new URL(`http://test.invalid/?${call.query.toString()}`),
        call.body,
      ) ?? apiError(404, 'not_found');

  it('is found by name, with a branch, and sent with the session', async () => {
    const server = answers()
      .on(`GET ${REPOSITORIES}`, fromDemo(REPOSITORIES))
      .on(`GET ${BRANCHES}`, fromDemo(BRANCHES))
      .on(CREATE, () => refusal('git_account_required', 'token_refused'));
    const { user, container } = await open(server);
    await user.click(await button('Repository: Add repository'));
    const picker = within(await screen.findByRole('dialog', { name: 'Add a repository' }));
    const search = picker.getByRole('combobox', { name: 'Search repositories' });
    expect(search).toHaveFocus();
    expect(await picker.findByRole('option', { name: /acme\/api/ })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await user.keyboard('web');
    await waitFor(() => {
      expect(picker.queryByRole('option', { name: /acme\/api/ })).toBeNull();
    });
    // All of it works with the keyboard alone.
    await waitFor(() => {
      expect(picker.getByRole('option', { name: /acme\/web/ })).toBeInTheDocument();
    });
    await user.keyboard('{Enter}');
    expect(await picker.findByRole('option', { name: 'Default branch' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.click(await picker.findByRole('option', { name: 'checkout-redesign' }));
    await user.click(picker.getByRole('button', { name: 'Add' }));
    const chip = 'Repository: acme/web checkout-redesign';
    expect(await button(chip)).not.toHaveAttribute('data-invalid');
    // After a choice the person goes on writing.
    await waitFor(() => {
      expect(composer()).toHaveFocus();
    });
    await user.keyboard('Fix the shop{Enter}');
    // The refusal marks the choice that it is about, and says where an account is connected.
    const alert = within(await screen.findByRole('alert'));
    expect(alert.getByRole('link', { name: 'Git accounts' })).toHaveAttribute('href', PAGE);
    expect(await button(chip)).toHaveAttribute('data-invalid');
    expect(composer()).toHaveValue('Fix the shop');
    expect(await axeViolations(container)).toEqual([]);
    expect(server.callsTo(CREATE)[0]?.body).toMatchObject({
      firstMessage: 'Fix the shop',
      repositories: [
        {
          host: 'github',
          fullName: 'acme/web',
          accountId: GIT_ACCOUNT_IDS.app,
          ref: 'checkout-redesign',
        },
      ],
    });

    await user.click(await button(chip));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(await button('Repository: Add repository')).not.toHaveAttribute('data-invalid');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('can be any address of a public one without an account', async () => {
    const server = answers({ accounts: [] })
      .on(RESOLVE, fromDemo(RESOLVE_PATH, 'POST'))
      .on(CREATE, () => apiError(500, 'internal'));
    const { user } = await open(server);
    await user.click(await button('Repository: Add repository'));
    const picker = within(await screen.findByRole('dialog', { name: 'Add a repository' }));
    expect(await picker.findByRole('link', { name: 'Connect GitHub' })).toHaveAttribute('href', PAGE);
    const search = picker.getByRole('combobox', { name: 'Search repositories' });
    await user.type(search, 'https://github.com/octo-example/gone');
    expect(await picker.findByRole('alert')).toHaveTextContent('Not found');
    await user.clear(search);
    await user.type(search, 'https://github.com/octo-example/notes.git');
    await user.click(await picker.findByRole('option', { name: /octo-example\/notes Public/ }));
    const ref = await picker.findByLabelText('Branch, tag or commit');
    await user.type(ref, 'v1..2');
    expect(picker.getByRole('alert')).toHaveTextContent('Git does not accept this name.');
    expect(picker.getByRole('button', { name: 'Add' })).toBeDisabled();
    await user.clear(ref);
    await user.type(ref, 'v1.2{Enter}');
    await waitFor(() => {
      expect(composer()).toHaveFocus();
    });
    await user.keyboard('Hello{Enter}');
    await waitFor(() => {
      expect(server.callsTo(CREATE)[0]?.body).toMatchObject({
        repositories: [{ host: 'github', url: 'https://github.com/octo-example/notes', ref: 'v1.2' }],
      });
    });
  });

  it('is not offered where git is turned off, and a session starts without one', async () => {
    const server = answers({ host: { enabled: false } }).on(CREATE, () => apiError(500, 'internal'));
    const { user } = await open(server);
    expect(screen.queryByRole('button', { name: /^Repository:/ })).toBeNull();
    await user.type(composer(), 'Hello{Enter}');
    await waitFor(() => {
      expect(server.callsTo(CREATE)).toHaveLength(1);
    });
    expect(server.callsTo(CREATE)[0]?.body).not.toHaveProperty('repositories');
  });

  it('can be several, each of them once', async () => {
    const server = answers()
      .on(`GET ${REPOSITORIES}`, fromDemo(REPOSITORIES))
      .on(`GET ${BRANCHES}`, fromDemo(BRANCHES))
      .on(CREATE, () => apiError(500, 'internal'));
    const { user } = await open(server);
    const dialog = async () => {
      await user.click(await button('Repository: Add repository'));
      return within(await screen.findByRole('dialog', { name: 'Add a repository' }));
    };
    for (const name of [/acme\/web/, /acme\/api/]) {
      const picker = await dialog();
      await user.click(await picker.findByRole('option', { name }));
      await user.click(picker.getByRole('button', { name: 'Add' }));
    }
    expect(await button('Repository: acme/web')).toBeInTheDocument();
    expect(await button('Repository: acme/api')).toBeInTheDocument();
    const picker = await dialog();
    const again = await picker.findByRole('option', { name: 'acme/web Is there already' });
    expect(again).toHaveAttribute('aria-disabled', 'true');
    await user.click(picker.getByRole('button', { name: 'Cancel' }));
    await user.type(composer(), 'Hello{Enter}');
    await waitFor(() => {
      expect(server.callsTo(CREATE)[0]?.body).toMatchObject({
        repositories: [{ fullName: 'acme/web' }, { fullName: 'acme/api' }],
      });
    });
  });

  it('has something to list in the demo', () => {
    expect(gitRepositories(now).length).toBeGreaterThan(1);
  });
});

it('shows in a session where the agent works, and what happened to the clone', async () => {
  const [session] = sessions(now);
  if (!session) throw new Error('no example session');
  const path = `${ORG}/sessions/${session.id}`;
  const repository: SessionRepository = {
    host: 'github',
    fullName: 'acme/web',
    url: 'https://github.com/acme/web',
    accountId: GIT_ACCOUNT_IDS.app,
    requestedRef: null,
    branch: null,
    commit: null,
    status: 'cloning',
    problem: null,
  };
  const shown = { ...session, repository };
  const server = answers()
    .on(`GET ${path}`, () => Response.json(shown))
    .on(`GET ${path}/connectors`, () => page([]))
    .on(`GET ${path}/access`, () => apiError(403, 'forbidden'))
    .on(`GET ${path}/secret-bindings`, () => page([]))
    .on(`GET ${ORG}/sessions`, () => page([listed(shown)]));
  // Wide enough for the details beside the conversation.
  setWindowWidth(1440);
  const { streams } = renderApp(`/o/acme/sessions/${session.id}`, server);
  await screen.findByRole('heading', { level: 1, name: shown.title });
  const stream = streams.at(-1);
  if (!stream) throw new Error('the page opened no stream');
  const turnId = '00000000-0000-4000-8000-000000000001';
  const status = { v: 1, type: 'repository.status', turnId } as const;
  act(() => {
    stream.open();
    stream.send(
      snapshotOf([{ ...status, change: 'cloning', repository, replaced: false }], { session: shown }),
    );
  });
  expect(await screen.findByText('Cloning acme/web')).toBeInTheDocument();
  await openTab('Overview');
  expect(screen.getByRole('link', { name: 'acme/web' })).toHaveAttribute('href', repository.url);
  act(() => {
    stream.send({
      ...status,
      change: 'failed',
      repository: { ...repository, status: 'failed', problem: 'no_access' },
      replaced: false,
    });
  });
  expect(
    await screen.findByText(/^acme\/web could not be cloned\. It does not exist, or/),
  ).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Git accounts' })).toHaveAttribute('href', PAGE);
  expect(screen.queryByText('Cloning acme/web')).toBeNull();
});
