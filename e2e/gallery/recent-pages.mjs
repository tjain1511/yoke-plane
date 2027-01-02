// Pages of the app in demo mode for compacting, deleting, names, ports and notes. `app.mjs` checks them with
// all others.
import { openTab } from './session-panel.mjs';

/** What the demo shows only when it is asked to, such as a wait. */
const pretend = (page, key, value = '1') =>
  page.evaluate(([key, value]) => globalThis.sessionStorage.setItem(key, value), [`yoke-demo-${key}`, value]);

async function chooseAll(page) {
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Select all shown' }).click();
  return page.getByRole('region', { name: 'Selected sessions' });
}

async function deletionsNotice(page, state) {
  await page.getByRole('list', { name: 'Sessions' }).waitFor();
  await pretend(page, 'deleting', state);
  await page.reload();
}

const dialog = { scope: '[role=dialog]', mobile: true, milestone: 'm25' };
const question = { ...dialog, scope: '[role=alertdialog]' };

export const recentPages = ({ chat, demoId }) => [
  {
    name: 'chat-compacted',
    milestone: 'm25',
    path: chat(18),
    mobile: true,
    pictureAt: 360,
    ready: async (page) => {
      const conversation = page.getByRole('log', { name: 'Conversation' });
      await conversation.getByText('Conversation compacted').first().waitFor();
      await conversation.getByRole('button', { name: /^Conversation compacted: automatic/ }).click();
      return conversation.getByText('a-section-with-a-rather-long-name', { exact: false });
    },
  },
  {
    ...question,
    name: 'session-delete',
    path: chat(3),
    ready: async (page) => {
      await page
        .getByRole('main')
        .getByRole('button', { name: /^More options for/ })
        .click();
      await page.getByRole('menuitem', { name: 'Delete session…' }).click();
      return page.getByRole('alertdialog').getByRole('button', { name: 'Delete session' });
    },
  },
  {
    ...question,
    name: 'sessions-delete-question',
    path: '/o/acme/sessions',
    ready: async (page) => {
      await (await chooseAll(page)).getByRole('button', { name: 'Delete' }).click();
      return page.getByRole('alertdialog').getByRole('button', { name: /^Delete \d+ sessions$/ });
    },
  },
  {
    name: 'sessions-deleting',
    milestone: 'm25',
    path: '/o/acme/sessions',
    mobile: true,
    ready: async (page) => {
      await deletionsNotice(page, 'now');
      return page.getByText('Removing what is left of 2 deleted sessions.');
    },
  },
  {
    name: 'sessions-deleting-delayed',
    milestone: 'm25',
    path: '/o/acme/sessions',
    mobile: true,
    ready: async (page) => {
      await deletionsNotice(page, 'delayed');
      return page.getByText('1 deleted session may still have a machine');
    },
  },
  {
    ...dialog,
    name: 'connector-rename',
    path: `/o/acme/settings/connectors/${demoId('012', 1)}`,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Rename' }).click();
      return page.getByRole('dialog', { name: /^Rename/ }).getByRole('textbox', { name: 'Name' });
    },
  },
  {
    name: 'ports-stopped',
    milestone: 'm25',
    path: chat(1),
    mobile: true,
    ready: async (page) => {
      const ports = (await openTab(page, 'Access')).getByRole('region', { name: 'Ports' });
      await ports.getByRole('button', { name: 'Add a port' }).click();
      await ports.getByRole('textbox', { name: /^Port/ }).fill('5173');
      await ports.getByRole('button', { name: 'Open port', exact: true }).click();
      await ports.getByRole('button', { name: 'More for Port 5173' }).click();
      await page.getByRole('menuitem', { name: 'Make it public…' }).click();
      await pretend(page, 'server-stopped');
      await page.getByRole('alertdialog').getByRole('button', { name: 'Make it public' }).click();
      await ports.getByText('Public', { exact: true }).waitFor();
      return ports.getByText('Not listening');
    },
  },
  {
    ...dialog,
    name: 'new-session-provider-note',
    path: '/o/acme/new',
    pictureAt: 360,
    ready: async (page) => {
      await page.getByRole('button', { name: /^Compute provider:/ }).click();
      // The note, and below it how large the machines are.
      const option = page.getByRole('option', { name: /team-eu/ });
      await option.getByText(/GiB/).waitFor();
      return option.getByText('For heavy builds and long test runs.');
    },
  },
];
