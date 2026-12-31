/** The panel of a session: beside the conversation, on a small screen a sheet. Not there while it is closed. */
export const sessionPanel = (page) =>
  page
    .getByRole('complementary', { name: 'Session panel' })
    .or(page.getByRole('dialog', { name: 'Session panel' }));

/** Goes to one of its tabs, for which it opens the panel, and gives what is in it. */
export async function openTab(page, name) {
  const tabs = page.getByRole('tablist', { name: 'Session panel' });
  const button = page.getByRole('button', { name: 'Session panel' });
  // Below a sheet the button cannot be reached.
  await tabs.or(button).first().waitFor();
  if (!(await tabs.isVisible())) await button.click();
  const tab = tabs.getByRole('tab', { name });
  await tab.waitFor();
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  const content = page.getByRole('tabpanel', { name, exact: true });
  await content.waitFor();
  return content;
}

/** Opens a row of the overview if it is closed. */
export async function openRow(page, name) {
  const overview = await openTab(page, 'Overview');
  const row = overview.getByRole('button', { name: new RegExp(`^${name}`) });
  await row.waitFor();
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
  const content = overview.getByRole('group', { name, exact: true });
  await content.waitFor();
  return content;
}

/** Closes it with its own button. Nothing of it stays. */
export async function closePanel(page) {
  await sessionPanel(page).getByRole('button', { name: 'Hide the panel' }).click();
  await sessionPanel(page).waitFor({ state: 'detached' });
}
