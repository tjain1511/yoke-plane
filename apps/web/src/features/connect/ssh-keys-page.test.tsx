import type { SshKey } from '@yoke/contracts';
import { screen, waitFor } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { expect, it } from 'vitest';
import { ME } from '../../demo/demo-data.ts';
import { apiError, FakeServer } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
// Loaded before the first test, see `renderApp`.
import './ssh-keys-page.tsx';

const KEYS = '/api/v1/me/ssh-keys';
const laptop: SshKey = {
  id: '00000000-0000-4000-8000-000000000091',
  name: 'laptop',
  type: 'ssh-ed25519',
  fingerprint: 'SHA256:synthetic',
  createdAt: new Date().toISOString(),
  lastUsedAt: null,
};

it('adds the public half of a key, and removes it after a question', async () => {
  let items: SshKey[] = [];
  const server = new FakeServer(ME)
    .on(`GET ${KEYS}`, () => Response.json({ items }))
    .on(`POST ${KEYS}`, () =>
      apiError(400, 'validation_failed', 'this is a private key; keep it to yourself'),
    )
    .on(`DELETE ${KEYS}/${laptop.id}`, () => {
      items = [];
      return new Response(null, { status: 204 });
    });
  const { user, container } = renderApp('/o/acme/settings/ssh-keys', server);
  expect(await screen.findByText(/^There is no key yet/)).toBeInTheDocument();
  const field = screen.getByRole('textbox', { name: /^Public key/ });
  await user.type(field, 'nonsense');
  await user.click(screen.getByRole('button', { name: 'Add the key' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This is a private key');
  server.on(`POST ${KEYS}`, () => {
    items = [laptop];
    return Response.json(laptop, { status: 201 });
  });
  await user.click(screen.getByRole('button', { name: 'Add the key' }));
  expect(await screen.findByText('SHA256:synthetic')).toBeInTheDocument();
  expect(server.callsTo(`POST ${KEYS}`)[1]?.body).toEqual({ publicKey: 'nonsense' });
  expect(field).toHaveValue('');
  expect(await axeViolations(container)).toEqual([]);

  await user.click(screen.getByRole('button', { name: 'Remove laptop' }));
  await user.click(await screen.findByRole('button', { name: 'Remove the key' }));
  await waitFor(() => {
    expect(screen.getByText(/^There is no key yet/)).toBeInTheDocument();
  });
});
