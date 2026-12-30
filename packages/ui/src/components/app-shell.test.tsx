import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { axeViolations, setWindowWidth } from '../testing/index.ts';
import { AppShell, NavigationButton, NavItem, Sidebar, TopBar, useSidebar } from './app-shell.tsx';

function Shell() {
  return (
    <AppShell
      sidebar={
        <Sidebar>
          <NavItem href="#sessions" active badge="3">
            Sessions
          </NavItem>
          <NavItem asChild>
            <a href="#audit">Audit</a>
          </NavItem>
        </Sidebar>
      }
      topBar={<TopBar />}
    >
      <h1>Page</h1>
    </AppShell>
  );
}

it('AppShell has landmarks, a skip link first, and marks the current page', async () => {
  const user = userEvent.setup();
  const { container } = render(<Shell />);
  await user.tab();
  expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveFocus();
  expect(screen.getByRole('main')).toHaveAttribute('id', 'content');
  expect(screen.getByRole('link', { name: /Sessions/ })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('link', { name: 'Audit' })).not.toHaveAttribute('aria-current');
  expect(await axeViolations(container)).toEqual([]);
});

it('AppShell opens the navigation in a sheet that closes when a link is followed', async () => {
  const user = userEvent.setup();
  setWindowWidth(400);
  render(<Shell />);
  await user.click(screen.getByRole('button', { name: 'Open navigation' }));
  const sheet = screen.getByRole('dialog', { name: 'Navigation' });
  expect(await axeViolations(sheet)).toEqual([]);
  await user.click(within(sheet).getByRole('link', { name: 'Audit' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('AppShell shows a rail, and a drawer where there is no room for either', () => {
  function State() {
    const state = useSidebar();
    return <p>{JSON.stringify([state?.wide, state?.collapsed])}</p>;
  }
  render(
    <AppShell collapsed sidebar={<State />} topBar={<TopBar narrowOnly>Acme</TopBar>}>
      Page
    </AppShell>,
  );
  expect(screen.getByRole('complementary', { name: 'Sidebar' })).toHaveTextContent('[true,true]');
  expect(screen.queryByRole('banner')).toBeNull();

  act(() => {
    setWindowWidth(400);
  });
  expect(screen.queryByRole('complementary')).toBeNull();
  fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Open navigation' }));
  // The drawer has room for the names.
  expect(screen.getByRole('dialog', { name: 'Navigation' })).toHaveTextContent('[false,false]');
});

it('a page can have the button for the drawer in a header of its own', () => {
  setWindowWidth(400);
  render(
    <AppShell sidebar={<Sidebar>{null}</Sidebar>} topBar={null}>
      <NavigationButton />
    </AppShell>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeInTheDocument();
});
