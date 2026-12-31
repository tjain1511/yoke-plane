import { act, screen, waitFor, within } from '@testing-library/react';
import { axeViolations, setWindowWidth } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { openGovernance } from '../../testing/governance-answers.ts';

const DESKTOP = 1440;
const PHONE = 390;
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const navigation = () => within(screen.getByRole('navigation', { name: 'Settings' }));
const names = (links: HTMLElement[]) =>
  links.map(
    (link) =>
      document.getElementById(link.getAttribute('aria-labelledby') ?? '')?.textContent ?? link.textContent,
  );

describe('beside the page, where there is room', () => {
  it('has every page once, in groups, and marks the current one', async () => {
    setWindowWidth(DESKTOP);
    const { container } = openGovernance('/rules');
    await heading('Rules and limits');
    await screen.findByRole('listitem', { name: 'Idle timeout' });
    expect(names(navigation().getAllByRole('link'))).toEqual([
      'Overview',
      'Git accounts',
      'SSH keys',
      'Harness accounts',
      'Account pools',
      'Connectors',
      'Skills',
      'Plugins',
      'Compute providers',
      'Connections',
      'API tokens',
      'Webhooks',
      'Events',
      'Members',
      'Rules and limits',
      'Usage',
      'Audit log',
    ]);
    expect(navigation().getAllByRole('list', { name: /./ })).toHaveLength(5);
    expect(navigation().getByRole('link', { current: 'page' })).toHaveTextContent('Rules and limits');
    // The navigation shows what is above, so nothing else does.
    expect(screen.queryByRole('link', { name: /^Back to/ })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('leaves out what somebody may not use', async () => {
    setWindowWidth(DESKTOP);
    openGovernance('/members', { role: 'viewer' });
    await heading('Members');
    expect(names(navigation().getAllByRole('link'))).toEqual([
      'Overview',
      'Compute providers',
      'Members',
      'Rules and limits',
      'Usage',
    ]);
  });

  it('gives the focus to the heading of the page that was chosen', async () => {
    setWindowWidth(DESKTOP);
    const { user } = openGovernance('/members');
    // Whoever opens an address starts at its beginning.
    expect(await heading('Members')).not.toHaveFocus();
    await user.click(navigation().getByRole('link', { name: 'Usage' }));
    expect(await heading('Usage')).toHaveFocus();
  });
});

describe('the search', () => {
  it('finds a page by what is in it, and opens the first with Enter', async () => {
    setWindowWidth(DESKTOP);
    const { user, router } = openGovernance('/usage');
    await heading('Usage');
    await user.type(screen.getByRole('searchbox', { name: 'Find a setting' }), 'invit');
    expect(names(navigation().getAllByRole('link'))).toContain('Members');
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/o/acme/settings/members');
    });
    expect(screen.getByRole('searchbox')).toHaveValue('');
  });

  it('finds a single rule and leads to its row', async () => {
    setWindowWidth(DESKTOP);
    const { user } = openGovernance('/members');
    await heading('Members');
    await user.type(screen.getByRole('searchbox'), 'idle timeout');
    await user.click(await navigation().findByRole('link', { name: 'Idle timeout' }));
    await heading('Rules and limits');
    await waitFor(async () => {
      expect(await screen.findByRole('listitem', { name: 'Idle timeout' })).toHaveFocus();
    });
  });

  it('says when nothing has the name', async () => {
    setWindowWidth(DESKTOP);
    const { user } = openGovernance('/members');
    await heading('Members');
    await user.type(screen.getByRole('searchbox'), 'zebra');
    expect(await screen.findByText('No setting has this name.')).toBeInTheDocument();
  });
});

describe('on a phone', () => {
  it('is the first page, and each page leads back to it', async () => {
    setWindowWidth(PHONE);
    const { user, container } = openGovernance('');
    await heading('Settings');
    expect(await axeViolations(container)).toEqual([]);
    await user.click(navigation().getByRole('link', { name: /^Members/ }));
    expect(await heading('Members')).toHaveFocus();
    expect(screen.queryByRole('navigation', { name: 'Settings' })).toBeNull();
    await user.click(screen.getByRole('link', { name: 'Back to Settings' }));
    await heading('Settings');
  });

  it('keeps the page when the window becomes wide', async () => {
    setWindowWidth(PHONE);
    openGovernance('/members');
    await heading('Members');
    act(() => {
      setWindowWidth(DESKTOP);
    });
    expect(navigation().getByRole('link', { current: 'page' })).toHaveTextContent('Members');
  });
});
