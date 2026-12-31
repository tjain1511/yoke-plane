import { fireEvent, screen, within } from '@testing-library/react';

/** What is beside the conversation of a session while it is open. A sheet has the same name. */
export const sessionPanel = () => screen.findByRole('complementary', { name: 'Session panel' });

/** Goes to one of its tabs, and opens it for that. */
export async function openTab(name: 'Overview' | 'Files' | 'Changes' | 'Outputs' | 'Access') {
  if (!screen.queryByRole('tablist', { name: 'Session panel' })) {
    fireEvent.click(await screen.findByRole('button', { name: 'Session panel' }));
  }
  const tabs = await screen.findByRole('tablist', { name: 'Session panel' });
  const tab = within(tabs).getByRole('tab', { name });
  if (tab.getAttribute('aria-selected') !== 'true') fireEvent.mouseDown(tab);
  return screen.findByRole('tabpanel', { name });
}

/** Opens a row of the overview, if it is not open yet. */
export async function openRow(name: string) {
  const overview = await openTab('Overview');
  const row = await within(overview).findByRole('button', { name: new RegExp(`^${name}`) });
  if (row.getAttribute('aria-expanded') !== 'true') fireEvent.click(row);
  return within(overview).findByRole('group', { name });
}
