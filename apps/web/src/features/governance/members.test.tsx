import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { demoMembers } from '../../demo/demo-governance.ts';
import { apiError, page } from '../../testing/fake-server.ts';
import { openGovernance } from '../../testing/governance-answers.ts';
import { whyKept } from './members.ts';

const API = '/api/v1/orgs/acme';
const [ada, grace, katherine, alan] = demoMembers(Date.now());
if (!ada || !grace || !katherine || !alan) throw new Error('no examples');
const dialog = () => screen.findByRole('dialog');

describe('members', () => {
  it('can be changed by administrators, except owners', async () => {
    const { server, user, container } = openGovernance('/members');
    const owner = await screen.findByRole('row', { name: /Katherine Johnson/ });
    expect(owner).toHaveTextContent('Only an owner can change this.');
    expect(within(owner).queryByRole('button')).toBeNull();
    expect(await axeViolations(container)).toEqual([]);

    await user.click(screen.getByRole('combobox', { name: 'Role of Grace Hopper' }));
    expect(screen.queryByRole('option', { name: 'Owner' })).toBeNull();
    await user.click(screen.getByRole('option', { name: 'Admin' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    expect(confirm.getByText('Change Grace Hopper from Member to Admin?')).toBeInTheDocument();
    await user.click(confirm.getByRole('button', { name: 'Change role' }));
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Role of Grace Hopper' })).toHaveTextContent('Admin');
    });
    expect(server.callsTo(`PATCH ${API}/members/${grace.user.id}`)[0]?.body).toEqual({ role: 'admin' });
  });

  it('are removed after a warning about what ends', async () => {
    const { server, user } = openGovernance('/members');
    const path = `DELETE ${API}/members/${grace.user.id}`;
    server.on(path, () => apiError(409, 'conflict', 'an organization needs somebody who can manage it'));
    await user.click(await screen.findByRole('button', { name: 'Remove Grace Hopper' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    expect(
      confirm.getByText(
        /Open pages stop receiving events.*machines are destroyed.*Personal harness accounts/,
      ),
    ).toBeInTheDocument();
    await user.click(confirm.getByRole('button', { name: 'Remove' }));
    expect(await confirm.findByText('an organization needs somebody who can manage it')).toBeInTheDocument();
    server
      .on(path, () => new Response(null, { status: 204 }))
      .on(`GET ${API}/members`, () => page([ada, katherine]));
    await user.click(confirm.getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(screen.queryByText('Grace Hopper')).toBeNull();
    });
  });

  it('are only listed for others, without invitations', async () => {
    const { server } = openGovernance('/members?invite=true', { role: 'member' });
    expect(await screen.findByRole('row', { name: /Grace Hopper/ })).toHaveTextContent('Member');
    for (const name of [/^Remove/, /^Invite/]) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(server.callsTo(`GET ${API}/invitations`)).toEqual([]);
  });

  it('keeps the last owner and the last administrator', () => {
    const admin = { ...ada, role: 'admin' as const };
    expect(whyKept('owner', katherine, [ada, katherine])).toBe('The last owner has to stay one.');
    expect(whyKept('owner', katherine, undefined)).toBeNull();
    expect(whyKept('admin', admin, [admin, grace])).toBe('The last administrator has to stay one.');
    expect(whyKept('admin', admin, [admin, katherine])).toBeNull();
    expect(whyKept('admin', alan, [admin, alan])).toBeNull();
  });
});

describe('invitations', () => {
  it('are made without an email, and listed with their status', async () => {
    const { server, user } = openGovernance('/members');
    expect(await screen.findByRole('row', { name: /dennis@example.test/ })).toHaveTextContent('Expired');
    expect(screen.getByText(/No email is sent: tell people yourself/)).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Invite' }));
    const form = within(await dialog());
    expect(form.queryByRole('radio', { name: 'Owner' })).toBeNull();
    await user.type(form.getByRole('textbox', { name: 'Email address' }), 'nobody');
    await user.click(form.getByRole('button', { name: 'Invite' }));
    expect(await form.findByText('Enter an email address.')).toBeInTheDocument();
    expect(await axeViolations(await dialog())).toEqual([]);

    const email = form.getByRole('textbox', { name: 'Email address' });
    await user.clear(email);
    await user.type(email, 'grace@example.test');
    await user.click(form.getByRole('button', { name: 'Invite' }));
    expect(await form.findByText('Somebody with this address is already a member.')).toBeInTheDocument();
    await user.clear(email);
    await user.type(email, 'radia@example.test');
    await user.click(form.getByRole('radio', { name: 'Viewer' }));
    await user.click(form.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByRole('row', { name: /radia@example.test/ })).toHaveTextContent('ViewerPending');
    const calls = server.callsTo(`POST ${API}/invitations`);
    expect(calls.map(({ headers }) => headers.get('idempotency-key'))).toHaveLength(2);
    expect(new Set(calls.map(({ headers }) => headers.get('idempotency-key'))).size).toBe(2);
  });

  it('are revoked after a confirmation', async () => {
    const { server, user } = openGovernance('/members');
    await user.click(
      await screen.findByRole('button', { name: 'Revoke the invitation of margaret@example.test' }),
    );
    const invitations = `DELETE ${API}/invitations/00000000-0000-4000-8013-000000000001`;
    server.on(invitations, () => new Response(null, { status: 204 }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(server.callsTo(invitations)).toHaveLength(1);
  });
});
