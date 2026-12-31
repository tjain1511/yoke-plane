import type { Me } from '@yoke/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { listed, ME, sessions } from '../../demo/demo-data.ts';
import { apiError, deferred, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { answerSettings } from '../../testing/settings-answers.ts';

const ACME_LIST = 'GET /api/v1/orgs/acme/sessions';
const GLOBEX_LIST = 'GET /api/v1/orgs/globex/sessions';
const emptyLists = (server: FakeServer) =>
  server.on(ACME_LIST, () => page([])).on(GLOBEX_LIST, () => page([]));

const meWith = (change: Partial<Me>): Me => ({ ...ME, ...change });
const [acme, globex] = ME.organizations;
if (!acme || !globex) throw new Error('the example user needs organizations');

describe('signed out', () => {
  it('offers the sign-in, which comes back to the same address', async () => {
    const { container, user, signIn } = renderApp('/o/acme/sessions?owner=all', new FakeServer(null));
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));
    // The memory history of the test does not move the address bar.
    expect(signIn).toHaveBeenCalledWith('/');
    // Leaving the page takes a moment. It does not start twice.
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(signIn).toHaveBeenCalledTimes(1);
    // Back from the sign-in with the button of the browser, which can bring the page as it was.
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(signIn).toHaveBeenCalledTimes(2);
    expect(document.title).toBe('Sign in · Yoke Plane');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('is where signing out leads, with nothing left in the cache', async () => {
    const server = emptyLists(new FakeServer()).on(
      'POST /auth/logout',
      () => new Response(null, { status: 204 }),
    );
    const { user, queryClient } = renderApp('/o/acme/sessions', server);
    await user.click(await screen.findByRole('button', { name: /^Account:/ }));
    expect(screen.getByRole('menu')).toHaveTextContent('ada@example.test');
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(server.callsTo('POST /auth/logout')[0]?.headers.get('x-csrf-token')).toBe(ME.csrfToken);
    expect(queryClient.getQueryCache().findAll({ queryKey: ['org'] })).toEqual([]);
  });
});

it('explains when the API cannot be reached, and tries again', async () => {
  const server = emptyLists(new FakeServer());
  let attempts = 0;
  server.on('GET /api/v1/me', () => {
    attempts += 1;
    return attempts === 1 ? new Response('Bad Gateway', { status: 502 }) : Response.json(ME);
  });
  const { user } = renderApp('/organizations', server);
  await user.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { name: 'Choose an organization' })).toBeInTheDocument();
});

describe('the start page', () => {
  it.each([
    ['the active organization', meWith({ activeOrganizationSlug: 'globex' }), '/o/globex/sessions'],
    ['the only organization', meWith({ organizations: [acme] }), '/o/acme/sessions'],
    ['the picker when there are several', ME, '/organizations'],
    [
      'the picker when the active one is no longer theirs',
      meWith({ activeOrganizationSlug: 'gone' }),
      '/organizations',
    ],
  ])('leads to %s', async (_name, me, address) => {
    const { router } = renderApp('/', emptyLists(new FakeServer(me)));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(address);
    });
  });

  it('lets people pick', async () => {
    const { container, user, router } = renderApp('/organizations', emptyLists(new FakeServer(ME)));
    const link = await screen.findByRole('link', { name: /Globex Research/ });
    expect(await axeViolations(container)).toEqual([]);
    await user.click(link);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/o/globex/sessions');
    });
  });

  it('says so when there is no organization', async () => {
    renderApp('/organizations', new FakeServer(meWith({ organizations: [] })));
    expect(await screen.findByText('You are not in an organization yet')).toBeInTheDocument();
  });
});

it('shows an organization the person is not in as not found, and asks the API nothing about it', async () => {
  const server = new FakeServer();
  const { container } = renderApp('/o/umbrella/sessions', server);
  expect(await screen.findByRole('heading', { name: 'Organization not found' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Choose an organization' })).toHaveAttribute(
    'href',
    '/organizations',
  );
  expect(server.calls.map(({ route }) => route)).toEqual(['GET /api/v1/me']);
  expect(await axeViolations(container)).toEqual([]);
});

it('explains an unknown address', async () => {
  renderApp('/nowhere', new FakeServer());
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
});

describe('switching the organization', () => {
  const choose = async (user: ReturnType<typeof renderApp>['user']) => {
    await user.click(await screen.findByRole('button', { name: /^Account:.*Acme/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: /Globex/ }));
  };

  it('tells the API, forgets the previous tenant and shows nothing of it', async () => {
    const globexAnswer = deferred<Response>();
    const server = new FakeServer()
      .on(ACME_LIST, () => page(sessions(Date.now()).map(listed)))
      .on(GLOBEX_LIST, () => globexAnswer.promise)
      .on('POST /api/v1/me/active-org', () => Response.json({}));
    const { user, router, queryClient } = renderApp('/o/acme/sessions', server);
    const title = 'Find out why the login test is flaky';
    expect(await screen.findByText(title)).toBeInTheDocument();

    await choose(user);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/o/globex/sessions');
    });
    expect(server.callsTo('POST /api/v1/me/active-org')[0]?.body).toEqual({ organizationSlug: 'globex' });
    // Globex has not answered yet: this is where data of the previous tenant would show.
    expect(await screen.findByText('Loading sessions')).toBeInTheDocument();
    expect(screen.queryByText(title)).toBeNull();
    expect(queryClient.getQueryCache().findAll({ queryKey: ['org', 'acme'] })).toEqual([]);

    globexAnswer.resolve(page([]));
    expect(await screen.findByText('No sessions yet')).toBeInTheDocument();
  });

  it('stays where it is when the API refuses', async () => {
    const server = emptyLists(new FakeServer()).on('POST /api/v1/me/active-org', () =>
      apiError(404, 'not_found'),
    );
    const { user, router } = renderApp('/o/acme/sessions', server);
    await choose(user);
    expect(await screen.findByText('The organization was not switched')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/o/acme/sessions');
  });
});

describe('navigation', () => {
  it.each([
    ['admin', true],
    ['member', false],
    ['viewer', false],
  ] as const)('for a %s offers the audit log: %s', async (role, offered) => {
    const me = meWith({ activeOrganizationSlug: 'acme', organizations: [{ ...acme, role }] });
    const view = renderApp('/o/acme/sessions', emptyLists(new FakeServer(me)));
    const { user } = view;
    const navigation = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(navigation).getByRole('link', { name: 'All sessions' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await user.click(within(navigation).getByRole('button', { name: /^Account:/ }));
    expect(screen.queryByRole('menuitem', { name: 'Audit log' }) !== null).toBe(offered);
  });

  it('leads to the settings', async () => {
    const { user } = renderApp('/o/acme/sessions', answerSettings(emptyLists(new FakeServer())));
    await user.click(await screen.findByRole('link', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  });

  it('leads to the component gallery during development', async () => {
    const { user } = renderApp('/o/acme/sessions', emptyLists(new FakeServer()));
    await user.click(await screen.findByRole('button', { name: /^Account:/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Gallery' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Component gallery' })).toBeInTheDocument();
  });
});
