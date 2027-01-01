import type { Me, Role } from '@yoke/contracts';
import { screen, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { expect, it } from 'vitest';
import { audit, COLLEAGUE_ID, ME } from '../../demo/demo-data.ts';
import { apiError, deferred, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
// Loaded before the first test, see `renderApp`.
import './audit-page.tsx';

const AUDIT = 'GET /api/v1/orgs/acme/audit';
const signedInAs = (role: Role): Me => ({
  ...ME,
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});

it('shows a placeholder, then who did what, with the detail on request', async () => {
  const answer = deferred<Response>();
  const { container, user } = renderApp(
    '/o/acme/audit',
    new FakeServer().on(AUDIT, () => answer.promise),
  );
  expect(await screen.findByText('Loading the audit log', undefined)).toBeInTheDocument();

  answer.resolve(page(audit(Date.now())));
  const table = await screen.findByRole('table', { name: 'Audit log' });
  const row = within(table).getByRole('row', { name: /connector.call/ });
  expect(row).toHaveTextContent('You');
  expect(row).toHaveTextContent('Denied');
  expect(within(table).getByRole('row', { name: /machine.created/ })).toHaveTextContent('System');
  expect(within(table).getByRole('row', { name: /session.message/ })).toHaveTextContent('Grace Hopper');
  expect(await axeViolations(container)).toEqual([]);

  const button = within(row).getByRole('button', { name: 'Detail of connector.call' });
  await user.click(button);
  expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('"delete_repository"')).toBeInTheDocument();
  expect(await axeViolations(container)).toEqual([]);
});

it('says when someone has left the organization', async () => {
  const [first] = audit(Date.now());
  const left = { ...first, actorKind: 'user', actorUserId: COLLEAGUE_ID, actor: null };
  renderApp(
    '/o/acme/audit',
    new FakeServer().on(AUDIT, () => page([left])),
  );
  expect(await screen.findByText(/^Former member /)).toBeInTheDocument();
});

it('pages with the cursor', async () => {
  const [first, second] = audit(Date.now());
  const server = new FakeServer().on(AUDIT, ({ query }) =>
    query.get('cursor') === 'older' ? page([second]) : page([first], 'older'),
  );
  const { user } = renderApp('/o/acme/audit', server);
  await user.click(await screen.findByRole('button', { name: 'Next' }));
  expect(await screen.findByText('session.created')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Previous' }));
  expect(await screen.findByText('approval.requested')).toBeInTheDocument();
});

it('handles nothing recorded, and failures', async () => {
  let failing = true;
  const server = new FakeServer().on(AUDIT, () => (failing ? apiError(500, 'internal') : page([])));
  const { container, user } = renderApp('/o/acme/audit', server);
  expect(await screen.findByText('The audit log could not be loaded')).toBeInTheDocument();
  expect(await axeViolations(container)).toEqual([]);
  failing = false;
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Nothing recorded yet')).toBeInTheDocument();
  expect(await axeViolations(container)).toEqual([]);
});

it.each(['viewer', 'member'] as const)('is closed to a %s, who causes no request', async (role) => {
  const server = new FakeServer(signedInAs(role));
  const { container } = renderApp('/o/acme/audit', server);
  expect(await screen.findByRole('heading', { name: "You don't have permission" })).toBeInTheDocument();
  expect(server.callsTo(AUDIT)).toEqual([]);
  expect(await axeViolations(container)).toEqual([]);
});
