/** The panel of a session: beside the conversation with its tabs at the edge, on a small screen a sheet. */
export const sessionPanel = (page) =>
  page
    .getByRole('complementary', { name: 'Session panel' })
    .or(page.getByRole('dialog', { name: 'Session panel' }));

/** Goes to one of its tabs, and gives what is in it. */
export async function openTab(page, name) {
  const tabs = page.getByRole('tablist', { name: 'Session panel' });
  const button = page.getByRole('button', { name: 'Session panel' });
  await tabs.or(button).first().waitFor();
  if (!(await tabs.isVisible())) await button.click();
  const tab = tabs.getByRole('tab', { name });
  await tab.waitFor();
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  const content = page.getByRole('tabpanel', { name, exact: true });
  await content.waitFor();
  return content;
}

/** Opens a row of the overview that is there because the session has something of its kind. */
export async function openRow(page, name) {
  const overview = await openTab(page, 'Overview');
  const row = overview.getByRole('button', { name: new RegExp(`^${name}`) });
  await row.waitFor();
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
  const content = overview.getByRole('group', { name, exact: true });
  await content.waitFor();
  return content;
}

const CHOICES = {
  Connectors: 'Connector',
  Skills: 'Skill',
  Plugins: 'Plugin',
  Connections: 'Connection',
};
/** The same from the menu, which also has what the session has nothing of yet. */
export async function openChoices(page, name) {
  const overview = await openTab(page, 'Overview');
  await overview.getByRole('button', { name: 'Add…' }).click();
  await page.getByRole('menuitem', { name: CHOICES[name], exact: true }).click();
  const content = overview.getByRole('group', { name, exact: true });
  await content.waitFor();
  return content;
}

/** Closes it with the tab that is open. Its tabs stay. */
export async function closePanel(page) {
  await page.getByRole('tablist', { name: 'Session panel' }).getByRole('tab', { selected: true }).click();
  await page.getByRole('tabpanel').waitFor({ state: 'detached' });
}
