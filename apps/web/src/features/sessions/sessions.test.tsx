import type { Me, Role } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { COLLEAGUE_ID, listed, ME, projects, sessions } from '../../demo/demo-data.ts';
import { SESSION_DEFAULTS } from '../../demo/demo-settings.ts';
import { apiError, deferred, FakeServer, page, type RecordedCall } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { answerSettings } from '../../testing/settings-answers.ts';

const LIST = 'GET /api/v1/orgs/acme/sessions';
const DEFAULTS = 'GET /api/v1/orgs/acme/session-defaults';
const PROJECTS = 'GET /api/v1/orgs/acme/projects';

const signedInAs = (role: Role): Me => ({
  ...ME,
  activeOrganizationSlug: 'acme',
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});
const examples = sessions(Date.now()).map(listed);
const [first, second] = examples;
if (!first || !second) throw new Error('no example sessions');

const queriesOf = (calls: RecordedCall[]) => calls.map(({ query }) => Object.fromEntries(query));

describe('the list', () => {
  it('shows a placeholder, then the sessions', async () => {
    const answer = deferred<Response>();
    const { container } = renderApp(
      '/o/acme/sessions',
      new FakeServer().on(LIST, () => answer.promise),
    );
    expect(await screen.findByText('Loading sessions')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);

    answer.resolve(page(examples));
    const list = await screen.findByRole('list', { name: 'Sessions' });
    const [row] = within(list).getAllByRole('listitem');
    expect(row).toHaveTextContent('Scripted (development)');
    expect(row).toHaveTextContent('Working');
    expect(within(list).getByRole('link', { name: first.title })).toHaveAccessibleDescription(
      'Machine running · agent is working',
    );
    // One status in each row, and nobody reads that an agent is idle.
    const rows = within(list).getAllByRole('listitem');
    for (const one of rows) expect(one.querySelectorAll('.glyph')).toHaveLength(1);
    expect(list).not.toHaveTextContent(/\bIdle\b/);
    expect(row).toHaveTextContent('just now');
    const pictures = [...list.querySelectorAll('.glyph')].map((glyph) => glyph.getAttribute('data-state'));
    expect(new Set(pictures)).toEqual(
      new Set(['busy', 'starting', 'awake', 'asleep', 'stopping', 'off', 'broken']),
    );
    expect(within(list).getByRole('link', { name: first.title })).toHaveAttribute(
      'href',
      `/o/acme/sessions/${first.id}`,
    );
    const warning = within(list).getByRole('button', { name: 'Work at risk' });
    expect(warning.parentElement).toHaveTextContent(/^Running/);
    expect(within(list).queryByText('Work at risk')).toBeNull();
    expect(document.title).toBe('All sessions · Yoke Plane');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('invites to start when it is empty', async () => {
    const server = answerSettings(new FakeServer())
      .on(LIST, () => page([]))
      .on(PROJECTS, () => page(projects(0)))
      .on(DEFAULTS, () => Response.json(SESSION_DEFAULTS));
    const { container, user } = renderApp('/o/acme/sessions', server);
    const empty = (await screen.findByText('No sessions yet')).closest('div')?.parentElement;
    expect(await axeViolations(container)).toEqual([]);
    if (!empty) throw new Error('no empty state');
    await user.click(within(empty).getByRole('link', { name: 'New chat' }));
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeInTheDocument();
  });

  it('explains a failure and tries again', async () => {
    let attempts = 0;
    const server = new FakeServer().on(LIST, () => {
      attempts += 1;
      return attempts === 1 ? apiError(500, 'internal', 'The database is resting.') : page(examples);
    });
    const { container, user } = renderApp('/o/acme/sessions', server);
    expect(await screen.findByRole('alert')).toHaveTextContent('The database is resting.');
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(first.title)).toBeInTheDocument();
  });

  it('pages forth and back', async () => {
    const server = new FakeServer().on(LIST, ({ query }) =>
      query.get('cursor') === 'next' ? page([second]) : page([first], 'next'),
    );
    const { user } = renderApp('/o/acme/sessions', server);
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByText(second.title)).toBeInTheDocument();
    expect(screen.queryByText(first.title)).toBeNull();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText(first.title)).toBeInTheDocument();
  });

  it('filters by status and, for admins, by owner, and keeps that in the address', async () => {
    const server = new FakeServer().on(LIST, () =>
      page([
        listed({ ...first, ownerUserId: COLLEAGUE_ID }),
        { ...second, ownerUserId: ME.organizations[0]?.id, owner: null },
      ]),
    );
    const { user, router } = renderApp('/o/acme/sessions', server);
    await user.click(await screen.findByRole('button', { name: 'Everyone’s' }));
    expect(await screen.findByText('Grace Hopper')).toHaveAttribute('title', 'grace@example.test');
    expect(screen.getByText(/^Former member /)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Archived' }));
    await waitFor(() => {
      expect(queriesOf(server.callsTo(LIST)).at(-1)).toMatchObject({ owner: 'all', status: 'archived' });
    });
    expect(queriesOf(server.callsTo(LIST))[0]).toMatchObject({ owner: 'me', status: 'open' });
    expect(router.state.location.search).toMatchObject({ owner: 'all', status: 'archived' });
    expect(screen.getByRole('button', { name: 'Archived' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('permissions', () => {
  it.each([
    ['viewer', { create: false, everyone: false }],
    ['member', { create: true, everyone: false }],
    ['admin', { create: true, everyone: true }],
  ] as const)('a %s is offered %o', async (role, { create, everyone }) => {
    // Asking for everyone's in the address does not help either.
    const server = new FakeServer(signedInAs(role)).on(LIST, () => page(examples));
    renderApp('/o/acme/sessions?owner=all', server);
    await screen.findByText(first.title);
    expect(screen.queryAllByRole('link', { name: 'New chat' })).toHaveLength(create ? 2 : 0);
    expect(screen.queryByRole('button', { name: 'Everyone’s' }) !== null).toBe(everyone);
    expect(server.callsTo(LIST)[0]?.query.get('owner')).toBe(everyone ? 'all' : 'me');
  });
});
