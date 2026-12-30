import { SignInErrorReason } from '@yoke/contracts';
import { screen } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { expect, it } from 'vitest';
import { ME } from '../../demo/demo-data.ts';
import { FakeServer } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { SIGN_IN_ERRORS } from './sign-in-error.ts';

it.each(SignInErrorReason.options)('explains %s and offers another try', async (reason) => {
  const server = new FakeServer(null);
  const { container, user, signIn } = renderApp(`/sign-in/error?reason=${reason}`, server);
  const { title, description } = SIGN_IN_ERRORS[reason];
  expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
  expect(screen.getByText(description)).toBeInTheDocument();
  expect(document.title).toBe(`${title} · Yoke Plane`);
  expect(await axeViolations(container)).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(signIn).toHaveBeenCalledWith('/');
  // The page must work for someone who cannot sign in.
  expect(server.calls).toEqual([]);
});

it.each(['', '?reason=%3Cscript%3E'])('has words for an address like "%s"', async (query) => {
  renderApp(`/sign-in/error${query}`, new FakeServer(null));
  expect(await screen.findByRole('heading', { name: SIGN_IN_ERRORS.unexpected.title })).toBeInTheDocument();
});

it.each(['/', '/organizations', '/o/acme/sessions'])(
  'tells someone without an organization at %s what to do',
  async (path) => {
    let member = false;
    const server = new FakeServer().on('GET /api/v1/me', () =>
      Response.json({ ...ME, organizations: member ? ME.organizations : [] }),
    );
    const { container, user } = renderApp(path, server);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'You are not in an organization yet' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/ada@example.test/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    member = true;
    server.on('GET /api/v1/orgs/acme/sessions', () => Response.json({ items: [], nextCursor: null }));
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(
      await screen.findByRole('heading', {
        name: path.startsWith('/o/') ? 'Sessions' : 'Choose an organization',
      }),
    ).toBeInTheDocument();
  },
);
