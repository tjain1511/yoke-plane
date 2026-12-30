import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { expect, it, vi } from 'vitest';
import { ThemeToggle } from '../components/app-shell.tsx';
import { setSystemDark } from '../testing/system-theme.ts';
import { THEME_STORAGE_KEY, ThemeProvider, useTheme } from './theme.tsx';

const applied = () => document.documentElement.dataset['theme'];

function renderToggle() {
  return render(
    <ThemeProvider>
      <ThemeToggle />
    </ThemeProvider>,
  );
}

it('follows the system until the user chooses', () => {
  renderToggle();
  expect(applied()).toBe('light');
  act(() => {
    setSystemDark(true);
  });
  expect(applied()).toBe('dark');
});

it('applies and persists a choice, which then ignores the system', async () => {
  const user = userEvent.setup();
  const { unmount } = renderToggle();
  await user.click(screen.getByRole('button', { name: 'Change theme' }));
  expect(screen.getByRole('menuitemradio', { name: 'System' })).toBeChecked();
  await user.click(screen.getByRole('menuitemradio', { name: 'Dark' }));
  expect(applied()).toBe('dark');
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

  unmount();
  document.documentElement.removeAttribute('data-theme');
  renderToggle();
  expect(applied()).toBe('dark');
  act(() => {
    setSystemDark(false);
  });
  expect(applied()).toBe('dark');
});

it('ignores an unknown stored value', () => {
  localStorage.setItem(THEME_STORAGE_KEY, 'sepia');
  renderToggle();
  expect(applied()).toBe('light');
});

it('follows a change made in another tab', () => {
  renderToggle();
  act(() => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY }));
  });
  expect(applied()).toBe('dark');
});

it('fails clearly outside the provider', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const Orphan = () => useTheme().theme;
  expect(() => render(<Orphan />)).toThrow('useTheme must be used inside ThemeProvider');
  error.mockRestore();
});

it('has changed the page before the effects of its children, which read its colours', () => {
  const read = vi.fn();
  function Reader() {
    const { resolvedTheme } = useTheme();
    useEffect(() => {
      read(resolvedTheme, applied());
    }, [resolvedTheme]);
    return null;
  }
  render(
    <ThemeProvider>
      <Reader />
    </ThemeProvider>,
  );
  act(() => {
    setSystemDark(true);
  });
  expect(read.mock.calls).toEqual([
    ['light', 'light'],
    ['dark', 'dark'],
  ]);
});
