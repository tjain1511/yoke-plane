// Opens every page of the app in demo mode, in both themes, on a desktop and on a phone, and in light on a
// tablet. Fails on accessibility violations, console errors, sideways page scroll, a chat that scrolls as a
// whole, and on a phone or tablet on controls that are too small for a finger. Pictures go to /tmp/app.
// Arguments choose the pages whose name contains one of them, and VISUAL_ONLY a theme, a size or both, such as
// "light mobile", or several of these with commas between them.
/* global axe, document, getComputedStyle, requestAnimationFrame, sessionStorage */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { caretDrift, typeMarkdown } from './caret.mjs';
import { measureFrames } from './frames.mjs';
import { recentPages } from './recent-pages.mjs';
import { closePanel, openRow, openTab, sessionPanel } from './session-panel.mjs';
import { settled, withoutMotion } from './settled.mjs';

const WEB_URL = 'http://127.0.0.1:5173';
const OUT = '/tmp/app';
const AXE_PATH = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
const AXE = readFileSync(AXE_PATH, 'utf8');
const touch = { hasTouch: true, isMobile: true };
/** An entry with a `height` is as wide as the narrowest phones, and that high. */
const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 } },
  /** As much as a browser on a laptop leaves. Only for pages with `laptop`. */
  laptop: { viewport: { width: 1512, height: 710 } },
  /** A smaller one. Only for pages with `compact`. */
  compact: { viewport: { width: 1280, height: 720 } },
  mobile: { viewport: { width: 390, height: 844 }, ...touch },
  tablet: { viewport: { width: 820, height: 1180 }, ...touch },
};
/** The widths a phone page is also laid out for, without a picture. */
const PHONE_WIDTHS = [360, 430];
/** In CSS pixels, each way. */
const FINGER = 44;
/** The height of a button in a sentence, with `touch-target-text`: more would cover one in the next line. */
const FINGER_IN_TEXT = 40;
/** Pages that are open at the same time. */
const AT_ONCE = Number(process.env.VISUAL_AT_ONCE ?? 4);
/** As in apps/web/src/demo, which has the numbers in SESSION_IDS, PROFILE_IDS, CONNECTOR_IDS and so on. */
const demoId = (group, number) => `00000000-0000-4000-8${group}-${String(number).padStart(12, '0')}`;
/** Without the panel beside it, which can list the same. */
const conversation = (page) => page.getByRole('log', { name: 'Conversation' });
const chat = (number) => `/o/acme/sessions/${demoId('004', number)}`;

/** A file to attach. */
const picture = async (name, background) => ({
  name,
  mimeType: 'image/png',
  buffer: await sharp({ create: { width: 480, height: 320, channels: 3, background } })
    .png()
    .toBuffer(),
});

/** One of the small controls around the composer. Its name goes on with what is chosen. */
const control = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}(:|$)`) });

async function openTerminal(page) {
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  const terminal = page.getByRole('region', { name: 'Terminal' });
  await terminal.locator('.xterm-helper-textarea:focus').waitFor({ state: 'attached' });
  // The distance is known, and the first two commands have run.
  await terminal.getByRole('button', { name: /^Distance: \d+ ms$/ }).waitFor();
  return terminal;
}

async function enter(page, command) {
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
}

/** The demo stays where it waits for so long, so that a picture shows what would be over at once. */
const hold = (page, pause) =>
  page.evaluate((pause) => {
    const start = globalThis.setTimeout;
    globalThis.setTimeout = (run, ms, ...rest) => start(run, ms === pause ? 600_000 : ms, ...rest);
  }, pause);

/**
 * Sends a message and stops the demo at its first pause of so many milliseconds, so that what is on its way
 * stays on its way.
 */
async function sendAndHold(page, message, pause) {
  await page.getByRole('textbox', { name: 'Message' }).fill(message);
  await hold(page, pause);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

/** A picture of `StatusGlyph` that moves. */
const glyph = (page, state) => page.getByRole('log').locator(`[data-state=${state}]`);

async function openPorts(page, typed) {
  const panel = (await openTab(page, 'Access')).getByRole('region', { name: 'Ports' });
  if (typed.length > 0) await panel.getByRole('button', { name: 'Add a port' }).click();
  for (const [port, label] of typed) {
    await panel.getByRole('textbox', { name: /^Port/ }).fill(port);
    await panel.getByRole('textbox', { name: /^Label/ }).fill(label);
    await panel.getByRole('button', { name: 'Open port', exact: true }).click();
  }
  return panel;
}

/** The whole way there: a commit, a push and a draft. */
async function openPullRequest(page) {
  const changes = await openTab(page, 'Changes');
  await changes.getByRole('button', { name: 'Commit', exact: true }).click();
  const committing = page.getByRole('dialog', { name: 'Commit all changes' });
  await committing.getByRole('button', { name: 'Commit', exact: true }).click();
  await committing.waitFor({ state: 'detached' });
  await changes.getByRole('button', { name: 'Push', exact: true }).click();
  await changes.getByRole('button', { name: 'Open pull request' }).click();
  const opening = page.getByRole('dialog', { name: 'Open a pull request' });
  await opening.getByRole('button', { name: 'Open pull request' }).click();
  await opening.waitFor({ state: 'detached' });
  return changes;
}

/** The menu of the harness with many models. In a new session, its account is connected first. */
async function openManyModels(page) {
  await control(page, 'Agent').click();
  await page.getByRole('menuitemradio', { name: /^Codex/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a harness account' });
  await dialog.getByRole('textbox', { name: 'Label' }).fill('My key');
  await dialog.getByRole('textbox', { name: /^API key/ }).fill('synthetic-key-for-tests');
  await dialog.getByRole('button', { name: 'Add account' }).click();
  await page.getByRole('button', { name: /^Agent: Codex/ }).click();
  return belowTheModels(page);
}

/** The effort, which has to be in sight without scrolling. */
async function belowTheModels(page) {
  const effort = page.getByRole('menuitem', { name: /^Effort/ });
  await effort.waitFor();
  await settled(page);
  const inSight = await effort.evaluate((row) => {
    const { top, bottom, left } = row.getBoundingClientRect();
    const at = document.elementFromPoint(left + 20, (top + bottom) / 2);
    return top >= 0 && bottom <= document.documentElement.clientHeight && row.contains(at);
  });
  if (!inSight) throw new Error('the effort is out of sight');
  return effort;
}

/** Starts to sign in to Antigravity, and gives a code. The demo knows some, see demo-settings.ts. */
async function signInTo(page, code) {
  await page.getByRole('textbox', { name: 'Label' }).fill('My Google plan');
  await page.getByRole('button', { name: 'Sign in with Antigravity' }).click();
  const field = page.getByRole('textbox', { name: /^Code/ });
  await field.waitFor();
  if (code === undefined) return;
  await field.fill(code);
  await page.getByRole('button', { name: 'Connect' }).click();
}

/** Each tab of the panel, and the commits, in a session with two repositories and three artifacts. */
const fullPanel = (state, number, own) =>
  Object.entries({
    overview: (panel) => panel.getByRole('button', { name: /^Changes of acme\/web/ }),
    changes: (panel) => panel.getByRole('button', { name: 'Push', exact: true }).first(),
    ...own,
  }).map(([view, ready]) => ({
    name: `panel-full-${state}-${view}`,
    milestone: 'm11',
    path: `${chat(number)}?view=${view}`,
    pictureAt: 360,
    mobile: true,
    laptop: true,
    ready: (page) => ready(sessionPanel(page)),
  }));

/** The row of tabs with the panel as it is at first, and as narrow and as wide as it can be. */
const tabRow = (name, { rem, names }) => ({
  name: `panel-tabs-${name}`,
  milestone: 'm11',
  path: `${chat(4)}?view=overview`,
  laptop: true,
  compact: true,
  mobile: rem === undefined,
  pictureAt: rem === undefined ? 360 : undefined,
  ready: async (page, { isTouch }) => {
    const panel = sessionPanel(page);
    const edge = panel.getByRole('separator', { name: 'Width of the panel' });
    await panel.getByRole('tablist').waitFor();
    // A sheet has no edge to pull.
    if (rem !== undefined && !isTouch) {
      for (
        let now = Number(await edge.getAttribute('aria-valuenow'));
        now !== rem;
        now += Math.sign(rem - now)
      ) {
        await edge.press(now < rem ? 'ArrowLeft' : 'ArrowRight');
      }
    }
    // A name that only a screen reader gets is one pixel wide.
    const visible = await panel
      .getByRole('tab')
      .evaluateAll((tabs) => tabs.filter((tab) => tab.querySelector('.truncate').offsetWidth > 1).length);
    // The sheet of a tablet has room for all of them, that of a phone has not.
    const expected = isTouch ? (page.viewportSize().width < 600 ? 1 : 4) : names;
    assert.equal(visible, expected, 'tabs with a visible name');
    return panel.getByRole('button', { name: /^Changes of acme\/web/ });
  },
});

/** Everything in the overview open, which is then a few times as high as the window, and a wheel beside it. */
const openRows = {
  name: 'panel-rows-open',
  milestone: 'm11',
  path: `${chat(3)}?view=overview`,
  laptop: true,
  compact: true,
  mobile: true,
  pictureAt: 360,
  ready: async (page, { isTouch }) => {
    const panel = sessionPanel(page);
    await panel.getByRole('button', { name: /^Connections/ }).waitFor();
    const closed = panel.getByRole('tabpanel').locator('button[aria-expanded=false]:not([aria-haspopup])');
    while ((await closed.count()) > 0) await closed.first().click();
    const { width, height } = page.viewportSize();
    if (!isTouch) {
      // What is here does not scroll itself, so the page would, if it could.
      for (const [x, y] of [
        [width / 2, 20],
        [100, height - 20],
        [width / 2, height - 60],
      ]) {
        await page.mouse.move(x, y);
        await page.mouse.wheel(0, 300);
        await page.waitForTimeout(100);
      }
    }
    // As focus and links to a card do it: everything around that can scroll is scrolled.
    const details = panel.getByRole('button', { name: /^Details/ });
    await details.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const around = await details.evaluate((element) => {
      const isScroller = (one) => getComputedStyle(one).overflowY === 'auto';
      let scroller = element;
      while (!isScroller(scroller)) scroller = scroller.parentElement;
      const found = [];
      for (let one = scroller.parentElement; one; one = one.parentElement) {
        const { scrollHeight, clientHeight, scrollTop, tagName } = one;
        if (scrollHeight > clientHeight || scrollTop !== 0) {
          found.push(`${tagName} holds ${scrollHeight} px in ${clientHeight}, scrolled by ${scrollTop}`);
        }
      }
      return { found, scrolls: scroller.scrollHeight > scroller.clientHeight };
    });
    assert.ok(around.scrolls, 'the overview is higher than its place');
    assert.deepEqual(around.found, [], 'only the overview itself scrolls');
    // Whatever else gets out of its place one day is cut off by the shell.
    const grown = await page.evaluate(() => {
      const stray = document.createElement('div');
      stray.style.cssText = 'position: absolute; top: 300vh; height: 1px; width: 1px';
      document.querySelector('main').append(stray);
      stray.scrollIntoView();
      const { scrollHeight, clientHeight, scrollTop } = document.scrollingElement;
      stray.remove();
      return scrollHeight - clientHeight + scrollTop;
    });
    assert.equal(grown, 0, 'the page cannot grow beyond the window');
    return details;
  },
};

const PAGES = [
  openRows,
  ...recentPages({ chat, demoId }),
  {
    name: 'signed-out',
    mobile: true,
    path: '/',
    signedOut: true,
    ready: (page) => page.getByRole('button', { name: 'Sign in' }),
  },
  {
    name: 'sign-in-error',
    path: '/sign-in/error?reason=account_disabled',
    signedOut: true,
    ready: (page) => page.getByRole('button', { name: 'Try again' }),
  },
  { name: 'organizations', path: '/', ready: (page) => page.getByRole('link', { name: /Globex/ }) },
  {
    name: 'sessions',
    path: '/o/acme/sessions',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Sessions' }),
  },
  {
    // A row for each status that a session can show.
    name: 'sessions-states',
    milestone: 'm12',
    path: '/o/acme/sessions',
    mobile: true,
    ready: async (page) => {
      const list = page.getByRole('list', { name: 'Sessions' });
      const machine = ['starting', 'awake', 'asleep', 'stopping', 'off', 'broken'];
      for (const state of [...machine, 'busy', 'asking', 'waiting', 'tending']) {
        await list.locator(`.glyph[data-state=${state}]`).first().waitFor();
      }
      const last = list.getByRole('listitem').last();
      await last.scrollIntoViewIfNeeded();
      return last;
    },
  },
  {
    name: 'chat-machine-failed',
    milestone: 'm12',
    path: chat(14),
    mobile: true,
    ready: async (page) => page.locator('main header .glyph[data-state=broken]'),
  },
  {
    name: 'sessions-at-risk',
    milestone: 'm12',
    path: '/o/acme/sessions',
    mobile: true,
    // The hint is outside of the landmarks, like every hint.
    scope: 'main',
    ready: async (page) => {
      const symbol = page.getByRole('button', { name: 'Work at risk' });
      await symbol.waitFor();
      if (await page.evaluate(() => globalThis.matchMedia('(pointer: coarse)').matches)) await symbol.tap();
      else await symbol.hover();
      return page.getByText(/^This machine will be destroyed at/).first();
    },
  },
  {
    name: 'sessions-menu',
    milestone: 'm12',
    path: '/o/acme/sessions',
    scope: '[role=menu]',
    mobile: true,
    ready: async (page) => {
      const row = page.getByRole('list', { name: 'Sessions' }).getByRole('listitem').nth(1);
      if (!(await page.evaluate(() => globalThis.matchMedia('(pointer: coarse)').matches))) await row.hover();
      await row.getByRole('button', { name: /^More options for/ }).click();
      return page.getByRole('menuitem', { name: 'Archive…' });
    },
  },
  {
    name: 'sessions-selected',
    milestone: 'm12',
    path: '/o/acme/sessions',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Select', exact: true }).click();
      const rows = page.getByRole('list', { name: 'Sessions' }).getByRole('checkbox');
      for (const index of [0, 2, 3]) await rows.nth(index).click();
      return page.getByText('3 selected');
    },
  },
  {
    name: 'sessions-selected-question',
    milestone: 'm12',
    path: '/o/acme/sessions',
    scope: '[role=alertdialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Select', exact: true }).click();
      await page.getByRole('checkbox', { name: 'Select all shown' }).click();
      await page
        .getByRole('region', { name: 'Selected sessions' })
        .getByRole('button', { name: 'End' })
        .click();
      return page.getByRole('alertdialog').getByRole('button', { name: /^End \d+ sessions$/ });
    },
  },
  {
    name: 'sidebar',
    milestone: 'm12',
    only: 'desktop',
    path: chat(4),
    ready: (page) => page.getByRole('list', { name: 'Previous 7 days' }),
  },
  {
    name: 'sidebar-projects',
    milestone: 'm12',
    only: 'desktop',
    path: chat(4),
    ready: async (page) => {
      await page.getByRole('button', { name: 'Group sessions' }).click();
      await page.getByRole('menuitemradio', { name: 'Project' }).click();
      return page.getByRole('list', { name: 'Platform' });
    },
  },
  {
    name: 'sidebar-session-menu',
    milestone: 'm12',
    only: 'desktop',
    path: chat(4),
    scope: '[role=menu]',
    ready: async (page) => {
      await page.getByRole('link', { name: 'Update the database client' }).hover();
      await page.getByRole('button', { name: 'More options for Update the database client' }).click();
      return page.getByRole('menuitem', { name: 'Archive…' });
    },
  },
  {
    name: 'sidebar-rail',
    milestone: 'm12',
    only: 'desktop',
    path: chat(4),
    ready: async (page) => {
      await page.getByRole('button', { name: 'Collapse sidebar' }).click();
      await page.mouse.move(700, 400);
      return page.getByRole('button', { name: 'Expand sidebar' });
    },
  },
  {
    name: 'sidebar-search',
    milestone: 'm12',
    path: '/o/acme/sessions',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('heading', { level: 1 }).waitFor();
      await page.keyboard.press('Control+K');
      return page.getByRole('option', { name: /^Find out why/ });
    },
  },
  {
    name: 'sidebar-search-words',
    milestone: 'm12',
    path: '/o/acme/sessions',
    scope: '[role=dialog]',
    ready: async (page) => {
      await page.getByRole('heading', { level: 1 }).waitFor();
      await page.keyboard.press('Control+K');
      await page.keyboard.type('re');
      await settled(page);
      return page.getByRole('option', { name: /^Rename the billing/ });
    },
  },
  {
    name: 'sidebar-account',
    milestone: 'm12',
    only: 'desktop',
    path: '/o/acme/settings',
    scope: '[role=menu]',
    ready: async (page) => {
      await page.getByRole('button', { name: /^Account:/ }).click();
      return page.getByRole('menuitem', { name: 'Sign out' });
    },
  },
  {
    name: 'sidebar-drawer',
    milestone: 'm12',
    path: chat(4),
    scope: '[role=dialog]',
    mobile: true,
    only: 'mobile',
    ready: async (page) => {
      await page.getByRole('button', { name: 'Open navigation' }).click();
      return page.getByRole('list', { name: 'Previous 7 days' });
    },
  },
  { name: 'sessions-empty', path: '/o/globex/sessions', ready: (page) => page.getByText('No sessions yet') },
  {
    name: 'new-session',
    path: '/o/acme/new',
    mobile: true,
    ready: (page) => control(page, 'Compute provider'),
  },
  {
    name: 'new-session-project',
    milestone: 'm9',
    path: '/o/acme/new',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Project').click();
      return page.getByRole('button', { name: 'Create a project' });
    },
  },
  {
    name: 'new-session-connect',
    milestone: 'm9',
    path: '/o/acme/new',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Agent').click();
      await page.getByRole('menuitemradio', { name: /^Codex/ }).click();
      return page.getByRole('button', { name: 'Add account' });
    },
  },
  {
    name: 'new-session-limits',
    milestone: 'm9',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: /^Usage limits/ }).click();
      await page.getByRole('meter', { name: 'Weekly limit' }).waitFor();
      return page.getByText(/^Live numbers are unavailable/);
    },
  },
  {
    name: 'new-session-limits-live',
    milestone: 'm9',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Agent').click();
      await page.getByRole('menuitemradio', { name: /^Codex/ }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a harness account' });
      await dialog.getByRole('radio', { name: 'Stored subscription' }).click();
      await dialog.getByRole('textbox', { name: 'Label' }).fill('My ChatGPT plan');
      await dialog.getByRole('textbox', { name: 'Login file' }).fill('{ "synthetic": true }');
      await dialog.getByRole('button', { name: 'Add account' }).click();
      await dialog.waitFor({ state: 'detached' });
      await page.getByRole('button', { name: 'Usage limits', exact: true }).click();
      return page.getByText('Updated just now');
    },
  },
  {
    name: 'chat-limits-refreshing',
    milestone: 'm9',
    path: chat(2),
    silentVendor: true,
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: /^Usage limits/ }).click();
      return page.getByText('Refreshing…');
    },
  },
  {
    name: 'new-session-repository',
    milestone: 'm10',
    path: '/o/acme/new',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Repository').click();
      return page.getByRole('option', { name: /acme\/web/ });
    },
  },
  {
    name: 'new-session-repositories',
    milestone: 'm13',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      for (const name of [/acme\/web/, /acme\/api/]) {
        await page.getByRole('button', { name: 'Repository: Add repository' }).click();
        const dialog = page.getByRole('dialog', { name: 'Add a repository' });
        await dialog.getByRole('option', { name }).click();
        await dialog.getByRole('button', { name: 'Add' }).click();
        await dialog.waitFor({ state: 'detached' });
      }
      return page.getByRole('button', { name: 'Repository: acme/api' });
    },
  },
  {
    name: 'new-session-branch',
    milestone: 'm10',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Repository').click();
      await page.getByRole('option', { name: /acme\/web/ }).click();
      await page.getByRole('option', { name: 'checkout-redesign' }).click();
      return page.getByRole('option', { name: 'checkout-redesign', selected: true });
    },
  },
  {
    name: 'new-session-address',
    milestone: 'm13',
    path: '/o/acme/new',
    scope: '[role=dialog]',
    ready: async (page) => {
      await control(page, 'Repository').click();
      await page
        .getByRole('combobox', { name: 'Search repositories' })
        .fill('https://github.com/octo-example/notes');
      return page.getByRole('option', { name: /octo-example\/notes Public/ });
    },
  },
  {
    name: 'new-session-agent',
    milestone: 'm11',
    scope: '[role=menu]',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Agent').click();
      return belowTheModels(page);
    },
  },
  {
    name: 'new-session-models',
    milestone: 'm11',
    scope: '[role=menu]',
    path: '/o/acme/new',
    mobile: true,
    ready: openManyModels,
  },
  {
    name: 'new-session-models-small',
    milestone: 'm11',
    scope: '[role=menu]',
    path: '/o/acme/new',
    mobile: true,
    height: 667,
    ready: openManyModels,
  },
  {
    name: 'new-session-effort',
    milestone: 'm11',
    scope: '[role=menu]',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      await (await openManyModels(page)).click();
      return page.getByRole('group', { name: 'Effort' });
    },
  },
  {
    name: 'new-session-account',
    milestone: 'm11',
    scope: '[role=menu]',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Agent').click();
      await page.getByRole('menuitem', { name: /^Account/ }).click();
      return page.getByRole('menuitemradio', { name: /^Acme shared key/ });
    },
  },
  {
    name: 'new-session-choices',
    milestone: 'm11',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Compute provider').click();
      await page.getByRole('option', { name: /^Daytona: team-eu/ }).click();
      await control(page, 'Agent').click();
      await page.getByRole('menuitemradio', { name: /^Sonnet/ }).click();
      // A menu that closes gives the focus back, which would close what was opened in the meantime.
      await page.getByRole('menu').waitFor({ state: 'detached' });
      await control(page, 'Connectors').click();
      await page.getByRole('checkbox', { name: 'GitHub' }).click();
      await page.keyboard.press('Escape');
      await page.getByRole('textbox', { name: 'Message' }).focus();
      // With the two servers of the plugin that is on by default.
      return page.getByRole('button', { name: 'Connectors: 3 connectors' });
    },
  },
  {
    name: 'new-session-markdown',
    milestone: 'm11',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Compute provider').waitFor();
      return typeMarkdown(page);
    },
  },
  {
    name: 'composer-markdown',
    milestone: 'm11',
    path: chat(4),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: /^Model:/ }).waitFor();
      return typeMarkdown(page);
    },
  },
  {
    // More text than the box is high.
    name: 'composer-long',
    milestone: 'm11',
    path: chat(4),
    mobile: true,
    ready: async (page) => {
      await typeMarkdown(page);
      for (let line = 1; line <= 14; line += 1) {
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type(`Line ${line} of a **long** message`);
      }
      return page.locator('[data-token=strong]').last();
    },
  },
  {
    name: 'message-markdown',
    milestone: 'm11',
    path: chat(5),
    mobile: true,
    ready: async (page) => {
      const message = page.getByRole('log').getByText(/^Build a small prototype/);
      await message.hover();
      return page.getByRole('button', { name: 'Copy sql' });
    },
  },
  {
    name: 'message-copied',
    milestone: 'm11',
    path: chat(5),
    mobile: true,
    ready: async (page) => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: WEB_URL });
      const copy = page.getByRole('log').getByRole('button', { name: 'Copy message' }).first();
      // The words are there for two seconds.
      await copy.click();
      return page.getByRole('log').getByText('Copied', { exact: true });
    },
  },
  {
    name: 'message-tokens',
    milestone: 'm11',
    path: chat(5),
    // Like a menu, it stands outside of the page.
    scope: '[data-radix-popper-content-wrapper]',
    mobile: true,
    ready: async (page, { isTouch }) => {
      const line = page.getByRole('log').getByRole('button', { name: /tokens/ });
      await (isTouch ? line.tap() : line.hover());
      return page.getByText('not reported').first();
    },
  },
  {
    // A harness that names the model with its effort.
    name: 'chat-antigravity',
    milestone: 'm9',
    path: chat(11),
    mobile: true,
    ready: async (page, { isTouch }) => {
      await page
        .getByRole('log')
        .getByText(/^Gemini Helium · High effort/)
        .waitFor();
      await page.getByRole('button', { name: /^Model: Gemini Helium/ }).waitFor();
      if (isTouch) return page.getByRole('log');
      // A plan costs nothing, and the model has a list price.
      const usage = (await openRow(page, 'Usage')).getByText('At list price, not paid');
      await usage.scrollIntoViewIfNeeded();
      return usage;
    },
  },
  {
    name: 'chat-antigravity-models',
    milestone: 'm9',
    scope: '[role=menu]',
    path: chat(11),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: /^Model: Gemini Helium/ }).click();
      await page.getByRole('menuitemradio', { name: /^Gemini Hydrogen/ }).waitFor();
      return belowTheModels(page);
    },
  },
  {
    name: 'git-accounts',
    milestone: 'm10',
    path: '/o/acme/settings/git',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('table', { name: 'Who is connected' }).waitFor();
      return page.getByRole('button', { name: 'Disconnect octo-example' });
    },
  },
  {
    name: 'chat-move',
    milestone: 'm9',
    path: chat(3),
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page
        .getByRole('main')
        .getByRole('button', { name: /^More options for/ })
        .click();
      await page.getByRole('menuitem', { name: 'Move to another provider' }).click();
      return page.getByRole('radio', { name: /team-eu/ });
    },
  },
  { name: 'chat-streaming', path: chat(1), mobile: true, ready: (page) => page.getByText(/took 340 ms/) },
  {
    name: 'chat-tool',
    path: chat(1),
    ready: async (page) => {
      await page.getByText(/took 340 ms/).waitFor();
      const card = page.getByRole('button', { name: /edit.*Done/ });
      await card.click();
      await card.scrollIntoViewIfNeeded();
      return page.getByText('1 line changed');
    },
  },
  {
    name: 'chat-approval',
    path: chat(2),
    mobile: true,
    ready: (page) => page.getByRole('button', { name: 'Allow', exact: true }),
  },
  {
    name: 'activity-agent',
    milestone: 'm11',
    path: chat(21),
    mobile: true,
    ready: async (page) => {
      const card = conversation(page).getByRole('button', { name: /^Subagent: Find callers/ });
      await card.click();
      await page.getByRole('button', { name: '1 subagent' }).waitFor();
      return page.getByText(/Four files name it/);
    },
  },
  {
    name: 'activity-agents',
    milestone: 'm11',
    path: chat(22),
    mobile: true,
    ready: (page) => page.getByRole('region', { name: '3 subagents' }),
  },
  {
    name: 'activity-approval',
    milestone: 'm11',
    path: chat(23),
    mobile: true,
    ready: async (page) => {
      await page.getByText('Asked by the subagent Write the changelog entries').waitFor();
      return page.getByRole('button', { name: 'Allow', exact: true });
    },
  },
  {
    name: 'activity-command',
    milestone: 'm11',
    path: chat(24),
    mobile: true,
    ready: async (page) => {
      const card = conversation(page).getByRole('button', { name: /^Background task: pnpm test/ });
      await card.click();
      return page.getByRole('group', { name: 'Latest output' });
    },
  },
  {
    name: 'background-overview',
    milestone: 'm11',
    path: `${chat(24)}?view=overview`,
    mobile: true,
    ready: async (page) => {
      const list = sessionPanel(page).getByRole('list', { name: 'Background work' });
      return list.getByRole('button', { name: 'Stop python3 -m http.server 8080' });
    },
  },
  {
    name: 'background-command',
    milestone: 'm11',
    path: `${chat(24)}?view=overview`,
    mobile: true,
    ready: async (page) => {
      await sessionPanel(page)
        .getByRole('button', { name: /^Background task: pnpm test/ })
        .click();
      return sessionPanel(page)
        .getByRole('region', { name: 'Output' })
        .getByText(/23 passed/);
    },
  },
  {
    name: 'background-agent',
    milestone: 'm11',
    path: `${chat(21)}?view=overview`,
    mobile: true,
    ready: async (page) => {
      await sessionPanel(page)
        .getByRole('button', { name: /^Subagent: Find callers/ })
        .click();
      return sessionPanel(page).getByText(/Four files name it/);
    },
  },
  {
    name: 'background-agent-write',
    milestone: 'm11',
    path: `${chat(22)}?view=overview`,
    mobile: true,
    ready: async (page) => {
      await sessionPanel(page)
        .getByRole('button', { name: /^Subagent: Check the amounts/ })
        .click();
      const box = sessionPanel(page).getByRole('textbox', { name: /^Write to Check the amounts/ });
      await box.fill('Look at refunds too.');
      return sessionPanel(page).getByRole('button', { name: 'Send' });
    },
  },
  {
    name: 'agent-questions',
    milestone: 'm11',
    path: chat(36),
    mobile: true,
    ready: async (page) => {
      const form = page.getByRole('group', { name: 'The agent asks you' });
      await form.getByRole('radio', { name: 'PostgreSQL' }).click();
      await form.getByRole('checkbox', { name: 'A new password' }).click();
      return form.getByRole('button', { name: 'Answer', exact: true });
    },
  },
  {
    name: 'activity-done',
    milestone: 'm11',
    path: chat(25),
    mobile: true,
    ready: async (page) => {
      return page.getByRole('region', { name: '2 subagents' });
    },
  },
  {
    name: 'activity-panel',
    milestone: 'm11',
    path: chat(22),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: '1 subagent' }).click();
      return page.getByRole('dialog', { name: 'Activity in this session' });
    },
  },
  {
    name: 'activity-panel-command',
    milestone: 'm11',
    path: chat(24),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: '2 background tasks · 1 process' }).click();
      return page.getByRole('dialog').getByRole('button', { name: 'Stop pnpm test --run' });
    },
  },
  {
    name: 'chat-image',
    milestone: 'm11',
    path: chat(2),
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Enlarge sign-in-page.png' }).click();
      return page.getByRole('dialog', { name: 'sign-in-page.png' }).getByRole('img');
    },
  },
  {
    name: 'chat-attach',
    milestone: 'm11',
    path: chat(4),
    mobile: true,
    ready: async (page) => {
      const picker = page.getByLabel('Images to attach');
      await picker.setInputFiles([
        await picture('before.png', '#0f766e'),
        await picture('after.png', '#7c3aed'),
        { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('no image') },
      ]);
      await page.getByText(/^notes\.txt is not/).waitFor();
      await page
        .getByText(/^Uploading/)
        .first()
        .waitFor({ state: 'detached' });
      return page.getByRole('button', { name: 'Remove after.png' });
    },
  },
  {
    name: 'new-session-attach',
    milestone: 'm11',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Compute provider').waitFor();
      await page.getByLabel('Images to attach').setInputFiles([await picture('design.png', '#b45309')]);
      await page
        .getByText(/^Uploading/)
        .first()
        .waitFor({ state: 'detached' });
      return page.getByRole('button', { name: 'Remove design.png' });
    },
  },
  {
    name: 'chat-machine-failed',
    path: chat(6),
    mobile: true,
    ready: async (page) => {
      await page.getByText('The machine is ready.').waitFor();
      const moving = await page.getByRole('log').locator('.status-text, .glyph').count();
      if (moving > 0) throw new Error('a machine that is gone is still on its way');
      return page.getByText(/^The machine did not start in time/);
    },
  },
  { name: 'chat-failed', path: chat(3), ready: (page) => page.getByRole('button', { name: 'Retry' }) },
  {
    name: 'panel-overview',
    milestone: 'm11',
    path: chat(2),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Allow', exact: true }).waitFor();
      return (await openTab(page, 'Overview')).getByRole('button', { name: /^Usage/ });
    },
  },
  {
    name: 'panel-overview-work',
    milestone: 'm11',
    path: chat(5),
    mobile: true,
    ready: async (page) =>
      (await openTab(page, 'Overview')).getByRole('button', { name: /^Changes of acme\/web/ }),
  },
  {
    name: 'panel-overview-empty',
    milestone: 'm11',
    laptop: true,
    compact: true,
    path: chat(3),
    mobile: true,
    ready: async (page) => {
      const overview = await openTab(page, 'Overview');
      const agent = overview.getByRole('region', { name: 'Agent' });
      for (const name of ['Connectors', 'Skills', 'Plugins', 'Connections', 'Private networks', 'Usage']) {
        await agent.getByRole('button', { name: new RegExp(`^${name}`) }).waitFor();
      }
      return overview.getByRole('button', { name: 'Add repository' });
    },
  },
  {
    name: 'panel-details',
    milestone: 'm11',
    path: chat(2),
    mobile: true,
    ready: async (page) => {
      const session = (await openRow(page, 'Details')).getByRole('button', { name: 'Copy the session ID' });
      await session.scrollIntoViewIfNeeded();
      return session;
    },
  },
  {
    name: 'panel-closed',
    milestone: 'm11',
    only: 'desktop',
    path: chat(2),
    ready: async (page) => {
      await page.getByRole('button', { name: 'Allow', exact: true }).waitFor();
      await openTab(page, 'Overview');
      await closePanel(page);
      // All that is left of it.
      return page.getByRole('button', { name: 'Session panel', expanded: false });
    },
  },
  // Nothing of the panel, and what its button says about it.
  {
    name: 'panel-toggle',
    // A tooltip is outside of every landmark.
    scope: 'header',
    milestone: 'm11',
    laptop: true,
    path: chat(4),
    ready: async (page) => {
      const toggle = page.getByRole('button', { name: 'Session panel', expanded: false });
      await toggle.waitFor();
      assert.equal(await page.getByRole('complementary', { name: 'Session panel' }).count(), 0);
      await toggle.hover();
      return page.getByRole('tooltip').getByText('Changes: some work is only on the machine');
    },
  },
  {
    name: 'panel-row-menu',
    scope: '[role=menu]',
    milestone: 'm11',
    laptop: true,
    mobile: true,
    path: `${chat(4)}?view=overview`,
    ready: async (page) => {
      await sessionPanel(page).getByRole('button', { name: 'More for acme/web' }).click();
      return page.getByRole('menuitem', { name: 'Remove from this session…' });
    },
  },
  {
    name: 'panel-changes-paused',
    milestone: 'm11',
    path: `${chat(4)}?view=changes`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByText(/The machine is paused/),
  },
  tabRow('default', { names: 4 }),
  tabRow('narrow', { rem: 24, names: 1 }),
  tabRow('wide', { rem: 64, names: 4 }),
  ...fullPanel('paused', 4, {
    files: (panel) => panel.getByText('The machine is paused'),
    access: (panel) => panel.getByText('The machine is paused'),
    history: (panel) => panel.getByRole('list', { name: 'Branches' }).first(),
  }),
  ...fullPanel('running', 1, {
    files: (panel) => panel.getByRole('tree', { name: 'Files of the workspace' }),
    access: (panel) => panel.getByRole('button', { name: 'Add a port' }),
    history: (panel) => panel.getByRole('list', { name: 'Commits' }),
  }),
  {
    name: 'chat-starting',
    milestone: 'm12',
    path: chat(4),
    mobile: true,
    ready: async (page) => {
      await sendAndHold(page, 'Go on with the notes', 900);
      await glyph(page, 'queued').waitFor();
      return glyph(page, 'starting');
    },
  },
  {
    name: 'chat-queued',
    milestone: 'm12',
    path: chat(3),
    mobile: true,
    ready: async (page) => {
      await sendAndHold(page, 'Try it again', 300);
      return glyph(page, 'queued');
    },
  },
  {
    name: 'chat-tool-running',
    milestone: 'm12',
    path: chat(3),
    mobile: true,
    ready: async (page) => {
      await sendAndHold(page, '/tool github create_issue {"title":"Broken redirect"}', 500);
      await glyph(page, 'working').waitFor();
      return glyph(page, 'tool');
    },
  },
  { name: 'chat-paused', path: chat(4), ready: (page) => page.getByText(/The machine is paused/) },
  {
    name: 'chat-paused-menu',
    path: chat(4),
    scope: '[role=menu]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: /^Status: Paused/ }).click();
      return page.getByRole('menuitem', { name: /^Wake machine/ });
    },
  },
  {
    name: 'chat-cleared',
    path: chat(17),
    mobile: true,
    ready: (page) => page.getByRole('separator', { name: 'Conversation cleared' }),
  },
  {
    name: 'chat-clear-dialog',
    path: chat(3),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('textbox', { name: 'Message' }).fill('/clear');
      await page.keyboard.press('Enter');
      return page.getByRole('alertdialog', { name: 'Clear the conversation?' });
    },
  },
  {
    name: 'chat-start-machine',
    path: chat(17),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('log').getByRole('button', { name: 'Start machine' }).click();
      return page.getByRole('alertdialog', { name: 'Start a new machine?' });
    },
  },
  {
    name: 'desktop-waking',
    path: chat(4),
    mobile: true,
    ready: async (page) => {
      await hold(page, 300);
      await page.getByRole('button', { name: 'Desktop', exact: true }).click();
      return page.getByRole('region', { name: 'Desktop' }).getByText('The machine is waking up');
    },
  },
  { name: 'chat-expiring', path: chat(5), ready: (page) => page.getByText(/will be destroyed at/) },
  {
    name: 'chat-changes',
    milestone: 'm10',
    path: chat(5),
    mobile: true,
    ready: async (page) =>
      (await openTab(page, 'Changes')).getByRole('button', { name: 'Commit', exact: true }),
  },
  {
    name: 'chat-repositories',
    milestone: 'm13',
    path: chat(5),
    mobile: true,
    ready: async (page) => {
      const list = (await openTab(page, 'Overview')).getByRole('region', { name: 'Repositories' });
      await list.getByText(/^It could not be cloned/).scrollIntoViewIfNeeded();
      return list.getByRole('button', { name: 'Clone again' });
    },
  },
  {
    name: 'chat-repository-cloning',
    milestone: 'm13',
    path: chat(5),
    ready: async (page) => {
      const list = (await openTab(page, 'Overview')).getByRole('region', { name: 'Repositories' });
      await list.getByRole('button', { name: 'Clone again' }).click();
      return list.getByText('Cloning', { exact: true });
    },
  },
  {
    name: 'chat-repository-remove',
    milestone: 'm13',
    path: chat(5),
    scope: '[role=alertdialog]',
    mobile: true,
    ready: async (page) => {
      const list = (await openTab(page, 'Overview')).getByRole('region', { name: 'Repositories' });
      await list.getByRole('button', { name: 'More for acme/api' }).click();
      await page.getByRole('menuitem', { name: 'Remove from this session…' }).click();
      return page.getByRole('alertdialog', { name: 'Remove acme/api?' });
    },
  },
  {
    name: 'chat-changes-commit',
    milestone: 'm10',
    path: chat(5),
    scope: '[role=dialog][data-state=open]',
    mobile: true,
    ready: async (page) => {
      await (await openTab(page, 'Changes')).getByRole('button', { name: 'Commit', exact: true }).click();
      return page.getByRole('dialog', { name: 'Commit all changes' });
    },
  },
  {
    name: 'chat-pull-request',
    milestone: 'm10',
    path: chat(5),
    mobile: true,
    ready: async (page) => (await openPullRequest(page)).getByText(/^#128 Draft$/),
  },
  {
    name: 'sessions-pull-request',
    milestone: 'm10',
    only: 'desktop',
    path: chat(5),
    ready: async (page) => {
      await (await openPullRequest(page)).getByText(/^#128 Draft$/).waitFor();
      await page.getByRole('link', { name: 'All sessions' }).click();
      return page.getByRole('list', { name: 'Sessions' }).getByText(/^#128 Draft$/);
    },
  },
  {
    name: 'workspace-files',
    milestone: 'm14',
    path: `${chat(5)}?view=files&path=web/src/export/csv.ts`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByRole('group', { name: 'Text of web/src/export/csv.ts' }),
  },
  {
    name: 'workspace-file-link',
    milestone: 'm19',
    path: chat(5),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Open report.ts at line 8 in the workspace' }).click();
      return sessionPanel(page).getByRole('group', { name: 'Text of web/src/export/report.ts' });
    },
  },
  {
    name: 'workspace-file-link-output',
    milestone: 'm19',
    path: chat(5),
    ready: async (page) => {
      await page.getByRole('button', { name: 'the summary: open summary.md in the workspace' }).click();
      return sessionPanel(page).getByRole('group', { name: 'Preview of outputs/summary.md' });
    },
  },
  {
    name: 'workspace-tree',
    milestone: 'm14',
    path: `${chat(5)}?view=files`,
    mobile: true,
    ready: async (page) => {
      const tree = sessionPanel(page).getByRole('tree', { name: 'Files of the workspace' });
      await tree.getByText('web', { exact: true }).click();
      await tree.getByText('src', { exact: true }).click();
      return tree.getByRole('treeitem', { name: 'index.ts' });
    },
  },
  {
    name: 'workspace-search',
    milestone: 'm14',
    path: `${chat(5)}?view=files`,
    ready: async (page) => {
      await sessionPanel(page).getByRole('searchbox', { name: 'Find a file' }).fill('export');
      return sessionPanel(page).getByRole('list', { name: 'Files found' });
    },
  },
  {
    name: 'workspace-markdown',
    milestone: 'm14',
    path: `${chat(5)}?view=files&path=web/README.md&wide=true`,
    ready: (page) => sessionPanel(page).getByRole('group', { name: 'Preview of web/README.md' }),
  },
  {
    name: 'workspace-large-file',
    milestone: 'm14',
    path: `${chat(5)}?view=files&path=web/data/rows.csv`,
    ready: (page) => sessionPanel(page).getByText(/^The first .* of /),
  },
  {
    name: 'workspace-picture',
    milestone: 'm14',
    path: `${chat(5)}?view=files&path=web/public/logo.svg`,
    ready: (page) => sessionPanel(page).getByRole('img', { name: 'web/public/logo.svg' }),
  },
  {
    name: 'workspace-changes',
    milestone: 'm14',
    path: `${chat(5)}?view=changes&path=src/export/report.ts`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByRole('group', { name: 'Changes of src/export/report.ts' }),
  },
  {
    name: 'workspace-side-by-side',
    milestone: 'm14',
    path: `${chat(5)}?view=changes&path=src/export/report.ts&wide=true`,
    ready: async (page) => {
      await sessionPanel(page).getByRole('button', { name: 'Before and after side by side' }).click();
      return sessionPanel(page).getByRole('group', { name: 'Changes of src/export/report.ts' });
    },
  },
  {
    name: 'workspace-history',
    milestone: 'm14',
    path: `${chat(5)}?view=history`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByRole('list', { name: 'Commits' }),
  },
  {
    name: 'workspace-commit',
    milestone: 'm14',
    path: `${chat(5)}?view=history`,
    mobile: true,
    ready: async (page) => {
      await sessionPanel(page)
        .getByRole('button', { name: /^Write rows as CSV/ })
        .click();
      return sessionPanel(page).getByRole('group', { name: 'Changes of src/export/csv.ts' });
    },
  },
  {
    // More artifacts than are shown at first, from an address of before.
    name: 'workspace-artifacts',
    milestone: 'm14',
    path: `${chat(5)}?view=outputs`,
    mobile: true,
    ready: async (page) => {
      const more = sessionPanel(page).getByRole('button', { name: /^Show all/ });
      await more.scrollIntoViewIfNeeded();
      return more;
    },
  },
  {
    name: 'workspace-artifact',
    milestone: 'm14',
    path: `${chat(5)}?view=outputs&artifact=${demoId('041', 1)}`,
    ready: (page) => sessionPanel(page).getByRole('group', { name: 'Preview of outputs/summary.md' }),
  },
  {
    name: 'workspace-preview-page',
    milestone: 'm21',
    path: `${chat(5)}?view=outputs&artifact=${demoId('041', 4)}`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByTitle('Preview of outputs/quoting.html'),
  },
  {
    name: 'workspace-preview-notebook',
    milestone: 'm21',
    path: `${chat(5)}?view=outputs&artifact=${demoId('041', 5)}`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByRole('list', { name: 'Cells' }),
  },
  {
    name: 'workspace-preview-log',
    milestone: 'm21',
    path: `${chat(5)}?view=outputs&artifact=${demoId('041', 6)}`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByText('sorts by date', { exact: false }),
  },
  {
    name: 'workspace-preview-tree',
    milestone: 'm21',
    path: `${chat(5)}?view=outputs&artifact=${demoId('041', 7)}`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByRole('button', { name: /report/ }),
  },
  {
    name: 'workspace-preview-video',
    milestone: 'm21',
    path: `${chat(5)}?view=outputs&artifact=${demoId('041', 8)}`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByLabel('Preview of outputs/report.webm'),
  },
  {
    name: 'workspace-preview-audio',
    milestone: 'm21',
    path: `${chat(5)}?view=outputs&artifact=${demoId('041', 9)}`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByLabel('Preview of outputs/done.wav'),
  },
  {
    name: 'workspace-preview-none',
    milestone: 'm21',
    path: `${chat(5)}?view=outputs&artifact=${demoId('041', 10)}`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByRole('link', { name: 'Download it' }),
  },
  {
    name: 'workspace-preview-table',
    milestone: 'm21',
    path: `${chat(5)}?view=outputs&artifact=${demoId('041', 2)}`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByRole('table'),
  },
  {
    name: 'workspace-preview-full-screen',
    milestone: 'm21',
    path: `${chat(5)}?view=outputs&artifact=${demoId('041', 4)}`,
    mobile: true,
    ready: async (page) => {
      await sessionPanel(page).getByRole('button', { name: 'Full screen' }).click();
      return page.getByRole('dialog', { name: 'outputs/quoting.html' });
    },
  },
  {
    name: 'workspace-paused',
    milestone: 'm14',
    path: `${chat(4)}?view=files`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByText('The machine is paused'),
  },
  {
    name: 'workspace-artifacts-gone',
    milestone: 'm14',
    path: `${chat(8)}?view=overview`,
    ready: (page) => sessionPanel(page).getByRole('list', { name: 'Artifacts' }),
  },
  {
    name: 'workspace-history-gone',
    milestone: 'm14',
    path: `${chat(8)}?view=history`,
    mobile: true,
    ready: (page) => sessionPanel(page).getByRole('list', { name: 'Branches' }),
  },
  {
    name: 'audit',
    path: '/o/acme/audit',
    mobile: true,
    ready: (page) => page.getByRole('table', { name: 'Audit log' }),
  },
  {
    name: 'new-session-harness',
    milestone: 'm2',
    path: '/o/acme/new',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Compute provider').click();
      return page.getByText(/Isolation: MicroVM/);
    },
  },
  {
    name: 'new-session-harness-list',
    milestone: 'm2',
    path: '/o/acme/new',
    scope: '[role=menu]',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Agent').click();
      return page.getByRole('menuitemradio', { name: /Antigravity/ });
    },
  },
  {
    name: 'settings',
    milestone: 'm2',
    path: '/o/acme/settings',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Harnesses' }),
  },
  {
    name: 'settings-member',
    milestone: 'm2',
    path: '/o/globex/settings',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Harnesses' }),
  },
  {
    name: 'settings-search',
    milestone: 'm2',
    path: '/o/acme/settings',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('searchbox', { name: 'Find a setting' }).fill('limit');
      return page.getByRole('link', { name: /^Rules and limits/ });
    },
  },
  {
    // The search leads to one line of a long page.
    name: 'settings-found',
    milestone: 'm2',
    path: '/o/acme/settings',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('searchbox', { name: 'Find a setting' }).fill('idle timeout');
      await page.getByRole('link', { name: 'Idle timeout' }).click();
      const row = page.getByRole('listitem', { name: 'Idle timeout' });
      await page.waitForFunction(() => document.activeElement?.matches('li'));
      return row;
    },
  },
  {
    name: 'providers',
    milestone: 'm2',
    path: '/o/acme/settings/providers',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Compute providers' }),
  },
  {
    name: 'provider',
    milestone: 'm2',
    path: `/o/acme/settings/providers/${demoId('010', 1)}`,
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Versions' }),
  },
  {
    name: 'provider-rename',
    milestone: 'm19',
    path: `/o/acme/settings/providers/${demoId('010', 1)}`,
    mobile: true,
    scope: '[role=dialog]',
    ready: async (page) => {
      await page.getByRole('button', { name: 'Rename' }).click();
      const dialog = page.getByRole('dialog', { name: 'Rename team-eu' });
      await dialog.getByRole('textbox', { name: 'Name' }).fill('sandbox-us');
      await dialog.getByRole('button', { name: 'Rename' }).click();
      return dialog.getByText('A provider profile with this name already exists.');
    },
  },
  {
    name: 'provider-note',
    milestone: 'm19',
    path: `/o/acme/settings/providers/${demoId('010', 1)}`,
    mobile: true,
    scope: '[role=dialog]',
    ready: async (page) => {
      await page.getByRole('button', { name: 'Edit note' }).click();
      return page.getByRole('dialog', { name: 'Note on team-eu' }).getByRole('textbox', { name: 'Note' });
    },
  },
  {
    name: 'provider-rotate-key',
    milestone: 'm2',
    path: `/o/acme/settings/providers/${demoId('010', 1)}`,
    mobile: true,
    scope: '[role=dialog]',
    ready: async (page) => {
      await page.getByRole('button', { name: 'New version' }).click();
      await page.getByLabel('New API key').fill('synthetic-key-for-the-picture');
      return page.getByRole('dialog');
    },
  },
  {
    name: 'provider-add-kind',
    milestone: 'm2',
    path: '/o/acme/settings/providers/new',
    mobile: true,
    ready: (page) => page.getByRole('radio', { name: 'Daytona' }),
  },
  {
    name: 'provider-add-settings',
    milestone: 'm2',
    path: '/o/acme/settings/providers/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('textbox', { name: 'Name' }).fill('team-us');
      await page.getByLabel('API key').fill('synthetic-key-for-the-picture');
      return page.getByRole('textbox', { name: 'Codex version' });
    },
  },
  {
    name: 'provider-add-refused',
    milestone: 'm2',
    path: `/o/acme/settings/providers/new?profile=${demoId('010', 2)}`,
    mobile: true,
    ready: (page) => page.getByText(/has no region/),
  },
  {
    name: 'harness-accounts',
    milestone: 'm2',
    path: '/o/acme/settings/harness-accounts',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Yours' }),
  },
  {
    name: 'harness-account-add',
    milestone: 'm2',
    path: '/o/acme/settings/harness-accounts?new=codex',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('radio', { name: 'Stored subscription' }).click();
      await page.getByRole('textbox', { name: 'Label' }).fill('My Codex plan');
      await page.getByRole('textbox', { name: 'Login file' }).fill('{\n  "synthetic": true\n}');
      return page.getByRole('dialog');
    },
  },
  ...[
    ['harness-sign-in', (page) => page.getByRole('button', { name: 'Sign in with Antigravity' })],
    [
      'harness-sign-in-code',
      async (page) => {
        await signInTo(page);
        return page.getByRole('textbox', { name: /^Code/ });
      },
    ],
    [
      'harness-sign-in-plan',
      async (page) => {
        await signInTo(page, 'plans');
        return page.getByRole('radio', { name: 'Example Workspace' });
      },
    ],
    [
      'harness-sign-in-failed',
      async (page) => {
        await signInTo(page, 'wrong');
        return page.getByText('The account was not connected');
      },
    ],
  ].map(([name, ready]) => ({
    name,
    milestone: 'm2',
    path: '/o/acme/settings/harness-accounts?new=antigravity',
    scope: '[role=dialog]',
    mobile: true,
    ready,
  })),
  {
    name: 'harness-sign-in-done',
    milestone: 'm2',
    path: '/o/acme/settings/harness-accounts?new=antigravity',
    mobile: true,
    ready: async (page) => {
      await signInTo(page, 'synthetic-code');
      return page.getByRole('button', { name: 'Rotate My Google plan' });
    },
  },
  {
    name: 'connectors',
    milestone: 'm3',
    path: '/o/acme/settings/connectors',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Connectors' }),
  },
  {
    name: 'connector',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/${demoId('012', 1)}`,
    mobile: true,
    ready: (page) => page.getByRole('table', { name: 'Tools' }),
  },
  {
    name: 'connector-tools',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/${demoId('012', 1)}`,
    mobile: true,
    ready: async (page) => {
      const row = page.getByRole('row').filter({ hasText: 'force_push' });
      await row.waitFor();
      await row.scrollIntoViewIfNeeded();
      return row;
    },
  },
  {
    name: 'connector-credential',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/${demoId('012', 2)}`,
    mobile: true,
    scope: '[role=dialog]',
    ready: async (page) => {
      await page.getByRole('button', { name: 'Add credential' }).click();
      await page
        .getByLabel(/^Your credential/)
        .last()
        .fill('synthetic-key-for-the-picture');
      return page.getByRole('dialog');
    },
  },
  {
    name: 'connector-add-command',
    milestone: 'm3',
    path: '/o/acme/settings/connectors/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('radio', { name: 'Everyone in the organization' }).click();
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('radio', { name: 'Command on the gateway' }).click();
      return page.getByText('The command runs without a sandbox');
    },
  },
  {
    name: 'connector-add-sign-in',
    milestone: 'm3',
    path: '/o/acme/settings/connectors/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('textbox', { name: 'Address' }).fill('https://tasks.example.test/mcp');
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('radio', { name: 'Header with a key' }).click();
      return page.getByRole('textbox', { name: 'Name of the header' });
    },
  },
  {
    name: 'connector-add-tools',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/new?connector=${demoId('012', 4)}`,
    mobile: true,
    ready: (page) => page.getByText('the connector answered with status 502'),
  },
  {
    name: 'connector-add-done',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/new?connector=${demoId('012', 3)}`,
    mobile: true,
    ready: (page) => page.getByText('It offers 2 tools'),
  },
  {
    name: 'connector-harness',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/${demoId('012', 9)}`,
    mobile: true,
    ready: (page) => page.getByRole('button', { name: 'Sign out' }),
  },
  {
    name: 'connector-harness-sign-in',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/${demoId('012', 9)}`,
    mobile: true,
    scope: '[role=dialog]',
    ready: async (page) => {
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out' }).click();
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.getByRole('button', { name: 'Start' }).click();
      return page.getByRole('textbox', { name: /^Address of that page/ });
    },
  },
  {
    name: 'connector-add-harness',
    milestone: 'm3',
    path: '/o/acme/settings/connectors/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('textbox', { name: 'Address' }).fill('https://sketches.example.test/mcp');
      await page.getByRole('button', { name: 'Check the address' }).click();
      await page.getByRole('radio', { name: 'The harness' }).click();
      return page.getByText('People sign in there with OAuth');
    },
  },
  {
    name: 'new-session-connectors',
    milestone: 'm3',
    path: '/o/acme/new',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Connectors').click();
      const github = page.getByRole('checkbox', { name: 'GitHub' });
      await github.click();
      await github.scrollIntoViewIfNeeded();
      return page.getByRole('link', { name: 'Add a credential for Issue tracker' });
    },
  },
  {
    name: 'chat-connectors',
    milestone: 'm3',
    path: chat(2),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Allow', exact: true }).waitFor();
      return (await openRow(page, 'Connectors')).getByRole('checkbox', { name: 'Issue tracker' });
    },
  },
  {
    name: 'chat-machine-servers',
    milestone: 'm3',
    path: chat(2),
    mobile: true,
    ready: async (page) => {
      const row = await openRow(page, 'Connectors');
      const enable = row.getByRole('button', { name: 'Enable database' });
      await enable.scrollIntoViewIfNeeded();
      return enable;
    },
  },
  {
    name: 'skills',
    milestone: 'm17',
    path: '/o/acme/settings/skills',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Skills' }),
  },
  {
    name: 'skill',
    milestone: 'm17',
    path: `/o/acme/settings/skills/${demoId('025', 3)}`,
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Versions' }),
  },
  {
    name: 'skill-add',
    milestone: 'm17',
    path: '/o/acme/settings/skills/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('combobox', { name: 'Start from' }).click();
      await page.getByRole('option', { name: 'conventional-commit' }).click();
      return page.getByRole('list', { name: 'Files' });
    },
  },
  {
    name: 'skill-import',
    milestone: 'm17',
    path: '/o/acme/settings/skills/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('radio', { name: 'Upload' }).click();
      await page
        .getByLabel('Choose a zip file')
        .setInputFiles({ name: 'skills.zip', mimeType: 'application/zip', buffer: Buffer.from('demo') });
      const found = page.getByRole('list', { name: 'Skills that were found' });
      await found.getByRole('checkbox', { name: 'Add release' }).click();
      return found.getByRole('textbox', { name: 'Name of release' });
    },
  },
  {
    name: 'new-session-skills',
    milestone: 'm17',
    path: '/o/acme/new',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Skills').click();
      return page.getByRole('checkbox', { name: 'review-change' });
    },
  },
  {
    name: 'chat-skills',
    milestone: 'm17',
    path: chat(1),
    mobile: true,
    ready: async (page) => {
      await page.getByText('Used the skill').waitFor();
      return (await openRow(page, 'Skills')).getByRole('checkbox', { name: 'review-change' });
    },
  },
  {
    name: 'plugins',
    milestone: 'm20',
    path: '/o/acme/settings/plugins',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Plugins' }),
  },
  {
    name: 'plugin',
    milestone: 'm20',
    path: `/o/acme/settings/plugins/${demoId('026', 1)}`,
    mobile: true,
    ready: async (page) => {
      await page.getByRole('list', { name: 'Versions' }).waitFor();
      await page.getByRole('button', { name: 'Read the repository again' }).click();
      return page.getByRole('region', { name: 'What is newer' });
    },
  },
  {
    name: 'plugin-servers',
    milestone: 'm20',
    path: `/o/acme/settings/plugins/${demoId('026', 1)}`,
    mobile: true,
    ready: async (page) => {
      const add = page.getByRole('link', { name: 'Add connector for metrics' });
      await add.scrollIntoViewIfNeeded();
      return add;
    },
  },
  {
    name: 'plugin-connector-add',
    milestone: 'm20',
    path: `/o/acme/settings/connectors/new?plugin=${demoId('026', 1)}&server=metrics`,
    mobile: true,
    ready: async (page) => {
      await page.getByText('Sessions with the plugin delivery have it').waitFor();
      return page.getByRole('radio', { name: 'Everybody adds their own' });
    },
  },
  {
    name: 'plugin-connector',
    milestone: 'm20',
    path: `/o/acme/settings/connectors/${demoId('012', 8)}`,
    mobile: true,
    ready: (page) => page.getByRole('table', { name: 'Tools' }),
  },
  {
    name: 'chat-plugin-connectors',
    milestone: 'm20',
    path: chat(2),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Allow', exact: true }).waitFor();
      const list = (await openRow(page, 'Connectors')).getByRole('list', { name: 'MCP servers of plugins' });
      await list.scrollIntoViewIfNeeded();
      return list;
    },
  },
  {
    name: 'plugin-add',
    milestone: 'm20',
    path: '/o/acme/settings/plugins/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('radio', { name: 'Upload' }).click();
      await page
        .getByLabel('Choose a zip file')
        .setInputFiles({ name: 'plugins.zip', mimeType: 'application/zip', buffer: Buffer.from('demo') });
      await page.getByRole('radio', { name: 'delivery' }).click();
      const word = page.getByRole('checkbox', { name: 'I have seen what it runs' });
      await word.scrollIntoViewIfNeeded();
      return word;
    },
  },
  {
    name: 'new-session-plugins',
    milestone: 'm20',
    path: '/o/acme/new',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Plugins').click();
      return page.getByRole('checkbox', { name: 'delivery' });
    },
  },
  {
    name: 'plugin-commands',
    milestone: 'm20',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('textbox', { name: 'Message' }).fill('/');
      return page.getByRole('option', { name: '/delivery:ship' });
    },
  },
  {
    name: 'chat-plugins',
    milestone: 'm20',
    path: chat(1),
    mobile: true,
    ready: async (page) => {
      await page.getByText('Used the command').waitFor();
      await page.getByRole('button', { name: 'Hook of delivery' }).click();
      return page.getByRole('group', { name: 'Output' });
    },
  },
  {
    name: 'oauth-signed-in',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/${demoId('012', 6)}`,
    mobile: true,
    ready: (page) => page.getByRole('button', { name: 'Sign out' }),
  },
  {
    name: 'oauth-sign-in-again',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/${demoId('012', 5)}`,
    mobile: true,
    ready: (page) => page.getByRole('button', { name: 'Sign in again' }),
  },
  {
    name: 'oauth-client',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/${demoId('012', 5)}`,
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Change client' }).click();
      return page.getByRole('dialog').getByRole('textbox', { name: 'Client ID' });
    },
  },
  {
    name: 'oauth-setup',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/new?connector=${demoId('012', 7)}`,
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Check the server' }).click();
      return page.getByText('The server supports signing in');
    },
  },
  {
    // In the demo a server with "client" in its name registers nobody.
    name: 'oauth-setup-client',
    milestone: 'm3',
    path: '/o/acme/settings/connectors/new',
    mobile: true,
    ready: async (page) => {
      const proceed = page.getByRole('button', { name: 'Continue' });
      await proceed.click();
      await page.getByRole('textbox', { name: 'Address' }).fill('https://client.example.test/mcp');
      await proceed.click();
      await page.getByRole('radio', { name: 'OAuth' }).click();
      await proceed.click();
      await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Time sheets');
      await page.getByRole('button', { name: 'Create connector' }).click();
      await page.getByRole('button', { name: 'Check the server' }).click();
      return page.getByRole('textbox', { name: 'Client ID' });
    },
  },
  {
    // The demo comes straight back from the other server.
    name: 'oauth-returned',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/${demoId('012', 7)}`,
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Sign in' }).click();
      return page.getByText('You are signed in');
    },
  },
  {
    name: 'oauth-denied',
    milestone: 'm3',
    path: `/o/acme/settings/connectors/${demoId('012', 7)}?signIn=denied&reason=access_denied`,
    mobile: true,
    ready: (page) => page.getByText('You did not allow the access'),
  },
  {
    name: 'oauth-unknown-user',
    milestone: 'm3',
    path: '/?signIn=failed&reason=wrong_user',
    signedOut: true,
    mobile: true,
    ready: (page) => page.getByRole('link', { name: 'Continue to Yoke Plane' }),
  },
  {
    name: 'secrets',
    milestone: 'm3',
    path: '/o/acme/settings/secrets',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('list', { name: 'What sessions get' }).waitFor();
      return page.getByRole('list', { name: 'Connections' });
    },
  },
  {
    name: 'secrets-member',
    milestone: 'm3',
    path: '/o/globex/settings/secrets',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'What sessions get' }),
  },
  {
    name: 'secrets-source',
    milestone: 'm3',
    path: `/o/acme/settings/secrets/${demoId('020', 2)}`,
    mobile: true,
    ready: async (page) => {
      await page.getByRole('list', { name: 'What sessions get from it' }).waitFor();
      // The status of the session says it too, for screen readers.
      return page.getByText('Vault refused the credential.', { exact: true });
    },
  },
  {
    name: 'secrets-source-replace',
    milestone: 'm3',
    path: `/o/acme/settings/secrets/${demoId('020', 2)}`,
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Replace settings' }).click();
      return page.getByRole('textbox', { name: 'Address' });
    },
  },
  {
    name: 'secrets-source-new-value',
    milestone: 'm3',
    path: '/o/acme/settings/secrets/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('textbox', { name: 'Name' }).fill('Package registry');
      await page.getByRole('button', { name: 'Add connection' }).click();
      return page.getByText('Enter the value.');
    },
  },
  {
    name: 'secrets-source-new-vault',
    milestone: 'm3',
    path: '/o/acme/settings/secrets/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('radio', { name: 'HashiCorp Vault' }).click();
      const address = page.getByRole('textbox', { name: 'Address' });
      await address.scrollIntoViewIfNeeded();
      return address;
    },
  },
  {
    name: 'secrets-source-new-aws',
    milestone: 'm3',
    path: '/o/acme/settings/secrets/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('radio', { name: 'AWS role' }).click();
      const key = page.getByLabel('Secret access key');
      await key.scrollIntoViewIfNeeded();
      return key;
    },
  },
  {
    name: 'connections-trust',
    milestone: 'm18',
    path: `/o/acme/settings/secrets/${demoId('020', 5)}`,
    mobile: true,
    ready: (page) => page.getByRole('heading', { name: 'Let it in on the other side' }),
  },
  {
    name: 'connections-new-network',
    milestone: 'm18',
    path: '/o/acme/settings/secrets/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('radio', { name: 'Private network' }).click();
      const routes = page.getByRole('textbox', { name: 'Routes' });
      await routes.scrollIntoViewIfNeeded();
      return routes;
    },
  },
  {
    name: 'connections-network',
    milestone: 'm18',
    path: `/o/acme/settings/secrets/${demoId('020', 6)}`,
    mobile: true,
    ready: (page) => page.getByText('[Peer]').first(),
  },
  {
    name: 'connections-aws-sign-in',
    milestone: 'm18',
    path: `/o/acme/settings/secrets/${demoId('020', 8)}`,
    mobile: true,
    ready: async (page) => {
      await page.getByRole('combobox', { name: 'Permission set' }).waitFor();
      const heading = page.getByRole('heading', { name: 'Sign-in to AWS' });
      await heading.scrollIntoViewIfNeeded();
      return heading;
    },
  },
  {
    name: 'connections-new-personal',
    milestone: 'm18',
    path: '/o/globex/settings/secrets/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('radio', { name: 'AWS Identity Center' }).click();
      return page.getByRole('textbox', { name: 'AWS access portal' });
    },
  },
  {
    name: 'secrets-give',
    milestone: 'm3',
    path: `/o/acme/settings/secrets/${demoId('020', 3)}`,
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Give it to sessions' }).click();
      return page.getByRole('textbox', { name: 'Variable 3' });
    },
  },
  {
    name: 'secrets-give-refused',
    milestone: 'm3',
    path: `/o/acme/settings/secrets/${demoId('020', 1)}`,
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Give it to sessions' }).click();
      await page.getByRole('textbox', { name: 'Variable' }).fill('PATH');
      await page.getByRole('button', { name: 'Save' }).click();
      return page.getByText('The platform or the harness uses this variable itself.');
    },
  },
  {
    name: 'secrets-new-session',
    milestone: 'm3',
    path: '/o/acme/new',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Connections').click();
      const database = page.getByRole('checkbox', { name: /^PGPASSWORD/ });
      await database.click();
      await database.scrollIntoViewIfNeeded();
      return database;
    },
  },
  {
    name: 'secrets-chat',
    milestone: 'm3',
    path: chat(1),
    mobile: true,
    ready: async (page) => {
      const database = (await openRow(page, 'Connections')).getByRole('checkbox', { name: /^PGPASSWORD/ });
      await database.scrollIntoViewIfNeeded();
      return database;
    },
  },
  {
    // Beside it a call that was refused because a sign-in had ended.
    name: 'secrets-chat-failed',
    milestone: 'm3',
    path: chat(9),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('link', { name: 'Open Customer database' }).waitFor();
      return page.getByText('A connection that this session needs does not work');
    },
  },
  {
    // Somebody's sign-in to AWS ended: the line in the conversation and the one above every page.
    name: 'connections-ended-chat',
    milestone: 'm18',
    path: chat(9),
    awsEnded: true,
    mobile: true,
    ready: async (page) => {
      await page.getByRole('region', { name: 'Sign-in to AWS' }).waitFor();
      await page.getByRole('button', { name: 'Sign in again' }).nth(1).waitFor();
      return page.getByText(/^Started without the connection Sandbox account/);
    },
  },
  {
    name: 'connections-ended',
    milestone: 'm18',
    path: `/o/acme/settings/secrets/${demoId('020', 8)}`,
    awsEnded: true,
    mobile: true,
    ready: (page) => page.getByText(/^Failing since/),
  },
  {
    name: 'connections-leave-out',
    milestone: 'm18',
    path: '/o/acme/new',
    scope: '[role=dialog]',
    awsEnded: true,
    mobile: true,
    ready: async (page) => {
      await control(page, 'Connections').click();
      const keys = page.getByRole('checkbox', { name: /^Keys for AWS programs from Sandbox account/ });
      await keys.click();
      return keys;
    },
  },
  {
    name: 'connections-sign-in-again',
    milestone: 'm18',
    path: '/o/acme/new',
    scope: '[role=dialog]',
    awsEnded: true,
    mobile: true,
    ready: async (page) => {
      const banner = page.getByRole('region', { name: 'Sign-in to AWS' });
      await banner.getByRole('button', { name: 'Sign in again' }).click();
      return page.getByText('ABCD-EFGH');
    },
  },
  {
    name: 'provider-ec2-add',
    milestone: 'm4',
    path: '/o/acme/settings/providers/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('radio', { name: 'AWS EC2' }).click();
      await page.getByRole('button', { name: 'Continue' }).click();
      return page.getByRole('textbox', { name: 'Instance type' });
    },
  },
  {
    name: 'provider-railway-add',
    milestone: 'm4',
    path: '/o/acme/settings/providers/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('radio', { name: 'Railway' }).click();
      await page.getByRole('button', { name: 'Continue' }).click();
      return page.getByRole('textbox', { name: 'Project ID' });
    },
  },
  {
    name: 'provider-ec2',
    milestone: 'm4',
    path: `/o/acme/settings/providers/${demoId('010', 4)}`,
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Versions' }),
  },
  {
    name: 'provider-railway',
    milestone: 'm4',
    path: `/o/acme/settings/providers/${demoId('010', 5)}`,
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Versions' }),
  },
  {
    name: 'rules',
    milestone: 'm5',
    path: '/o/acme/settings/rules',
    mobile: true,
    ready: (page) => page.getByRole('listitem', { name: 'Idle timeout' }),
  },
  {
    name: 'rules-project',
    milestone: 'm5',
    path: `/o/acme/settings/rules?scope=project&project=${demoId('003', 1)}`,
    mobile: true,
    ready: (page) => page.getByRole('heading', { name: 'Decided elsewhere' }),
  },
  {
    name: 'rules-read-only',
    milestone: 'm5',
    path: '/o/globex/settings/rules',
    mobile: true,
    ready: (page) => page.getByText('You can read these settings, not change them'),
  },
  {
    name: 'rules-change',
    milestone: 'm5',
    path: '/o/acme/settings/rules',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Change Maximum lifetime' }).click();
      return page.getByRole('textbox', { name: 'Highest value' });
    },
  },
  {
    name: 'rules-provider',
    milestone: 'm19',
    path: '/o/acme/settings/rules',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Change Default provider profile' }).click();
      await page.getByRole('radio', { name: 'Set it here' }).click();
      return page.getByRole('radio', { name: 'team-eu' });
    },
  },
  {
    name: 'rules-preview',
    milestone: 'm5',
    path: '/o/acme/settings/rules',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Change Idle timeout' }).click();
      await page.getByRole('radio', { name: 'Set it here' }).click();
      await page.getByRole('textbox', { name: 'Value' }).fill('10');
      await page.getByRole('switch', { name: /^Lock it/ }).click();
      await page.getByRole('button', { name: 'Preview' }).click();
      return page.getByRole('button', { name: 'Save' });
    },
  },
  {
    name: 'rules-history',
    milestone: 'm5',
    path: '/o/acme/settings/rules?view=history',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Changes' }),
  },
  {
    name: 'rules-rollback',
    milestone: 'm5',
    path: '/o/acme/settings/rules?view=history',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page
        .getByRole('button', { name: /^Roll back/ })
        .nth(2)
        .click();
      return page.getByRole('list', { name: 'What changes' });
    },
  },
  {
    name: 'usage',
    milestone: 'm5',
    path: '/o/acme/settings/usage',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('meter', { name: 'All sessions at once' }).waitFor();
      return page.getByRole('table', { name: 'Usage this month' });
    },
  },
  {
    name: 'usage-cost',
    milestone: 'm9',
    path: '/o/acme/settings/usage?view=cost',
    mobile: true,
    ready: (page) => page.getByRole('table', { name: 'Subscriptions by model' }),
  },
  {
    name: 'usage-cost-chart',
    milestone: 'm9',
    path: '/o/acme/settings/usage?view=cost',
    mobile: true,
    ready: async (page) => {
      const chart = page.getByRole('group', { name: 'Cost by day, in UTC' });
      await chart.focus();
      await page.keyboard.press('Home');
      return chart.getByText('claude-sonnet-5-6').first();
    },
  },
  {
    name: 'usage-subscriptions',
    milestone: 'm9',
    path: '/o/acme/settings/usage?view=cost',
    mobile: true,
    ready: async (page) => {
      const limits = page.getByRole('region', { name: 'Limits of subscriptions' });
      await limits.scrollIntoViewIfNeeded();
      return limits.getByRole('meter', { name: 'Weekly limit' });
    },
  },
  {
    name: 'model-prices',
    milestone: 'm9',
    path: '/o/acme/settings/rules',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Change Model prices' }).click();
      await page.getByRole('radio', { name: 'Set it here' }).click();
      return page.getByRole('group', { name: 'gpt-6-sol' });
    },
  },
  {
    name: 'chat-limits',
    milestone: 'm9',
    path: chat(2),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: /^Usage limits/ }).click();
      return page.getByRole('meter', { name: 'Weekly limit' });
    },
  },
  {
    name: 'usage-used-up',
    milestone: 'm5',
    path: '/o/globex/settings/usage',
    mobile: true,
    ready: (page) => page.getByText('The machine hours of this month are used up'),
  },
  {
    name: 'members',
    milestone: 'm5',
    path: '/o/acme/settings/members',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('table', { name: 'Invitations' }).waitFor();
      return page.getByRole('table', { name: 'Members' });
    },
  },
  {
    name: 'members-invite',
    milestone: 'm5',
    path: '/o/acme/settings/members?invite=true',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('textbox', { name: 'Email address' }).fill('radia@example.test');
      return page.getByRole('dialog');
    },
  },
  {
    name: 'members-remove',
    milestone: 'm5',
    path: '/o/acme/settings/members',
    scope: '[role=alertdialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Remove Grace Hopper' }).click();
      return page.getByRole('alertdialog');
    },
  },
  {
    name: 'tokens',
    milestone: 'm6',
    path: '/o/acme/settings/automation/tokens',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Tokens of the organization' }),
  },
  {
    name: 'token-new',
    milestone: 'm6',
    path: '/o/acme/settings/automation/tokens/new?kind=service',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('textbox', { name: 'Name' }).fill('Build server');
      await page.getByRole('button', { name: 'Choose what it takes to run sessions' }).click();
      const usage = page.getByRole('checkbox', { name: 'Read usage' });
      await usage.scrollIntoViewIfNeeded();
      return usage;
    },
  },
  {
    // The value is made up by the demo, and says so.
    name: 'token-once',
    milestone: 'm6',
    path: '/o/acme/settings/automation/tokens/new',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('textbox', { name: 'Name' }).fill('My laptop');
      await page.getByRole('button', { name: 'Choose what it takes to run sessions' }).click();
      await page.getByRole('button', { name: 'Create token' }).click();
      return page.getByText('Copy it now. It is not shown again.');
    },
  },
  {
    name: 'token-revoke',
    milestone: 'm6',
    path: '/o/acme/settings/automation/tokens',
    mobile: true,
    scope: '[role=alertdialog]',
    ready: async (page) => {
      await page.getByRole('button', { name: 'Revoke Build server' }).click();
      return page.getByRole('alertdialog');
    },
  },
  {
    name: 'pools',
    milestone: 'm6',
    path: '/o/acme/settings/automation/pools',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Accounts of Trial keys' }),
  },
  {
    name: 'pool-edit',
    milestone: 'm6',
    path: '/o/acme/settings/automation/pools',
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Edit Claude keys' }).click();
      return page.getByRole('checkbox', { name: 'Acme shared key' });
    },
  },
  {
    name: 'new-session-pool',
    milestone: 'm6',
    path: '/o/acme/new',
    mobile: true,
    ready: async (page) => {
      await control(page, 'Agent').click();
      await page.getByRole('menuitem', { name: /^Account/ }).click();
      await page.getByRole('menuitemradio', { name: /Trial keys/ }).click();
      await page.keyboard.type('Hello');
      await page.keyboard.press('Enter');
      return page.getByText(/No account of this pool can take a session now/);
    },
  },
  {
    name: 'webhooks',
    milestone: 'm6',
    path: '/o/acme/settings/automation/webhooks',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Webhooks' }),
  },
  {
    name: 'webhook',
    milestone: 'm6',
    path: `/o/acme/settings/automation/webhooks/${demoId('015', 1)}`,
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Deliveries' }),
  },
  {
    name: 'webhook-deliveries',
    milestone: 'm6',
    path: `/o/acme/settings/automation/webhooks/${demoId('015', 1)}`,
    mobile: true,
    ready: async (page) => {
      const last = page.getByRole('list', { name: 'Deliveries' }).getByRole('listitem').last();
      await last.waitFor();
      await last.scrollIntoViewIfNeeded();
      return last;
    },
  },
  {
    name: 'webhook-new',
    milestone: 'm6',
    path: '/o/acme/settings/automation/webhooks/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('combobox', { name: 'Harness', exact: true }).click();
      await page.getByRole('option', { name: 'Claude Code' }).click();
      return page.getByRole('combobox', { name: 'Harness account or pool' });
    },
  },
  {
    name: 'webhook-provider',
    milestone: 'm19',
    path: '/o/acme/settings/automation/webhooks/new',
    scope: '[role=listbox]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('combobox', { name: 'Compute provider' }).click();
      return page.getByRole('option', { name: 'Daytona: team-eu' });
    },
  },
  {
    name: 'webhook-message',
    milestone: 'm6',
    path: '/o/acme/settings/automation/webhooks/new',
    mobile: true,
    ready: async (page) => {
      await page
        .getByRole('textbox', { name: 'Message template' })
        .fill('Look into issue {{issue.number}}: {{issue.title}}\nReported by {{issue.author}}');
      await page.getByRole('radio', { name: 'One session for every key' }).click();
      await page.getByRole('textbox', { name: 'Path of the key' }).fill('issue.number');
      await page.getByRole('group', { name: 'Preview', exact: true }).scrollIntoViewIfNeeded();
      return page.getByText('In the sample the key is “7”.');
    },
  },
  {
    name: 'webhook-reach',
    milestone: 'm6',
    path: '/o/acme/settings/automation/webhooks/new',
    mobile: true,
    ready: async (page) => {
      const create = page.getByRole('button', { name: 'Create webhook' });
      await page.getByRole('checkbox', { name: 'GitHub' }).waitFor();
      await create.scrollIntoViewIfNeeded();
      return create;
    },
  },
  {
    name: 'events',
    milestone: 'm6',
    path: '/o/acme/settings/automation/events',
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Subscriptions' }),
  },
  {
    name: 'event-subscription',
    milestone: 'm6',
    path: `/o/acme/settings/automation/events/${demoId('016', 1)}`,
    mobile: true,
    ready: (page) => page.getByRole('list', { name: 'Deliveries' }),
  },
  {
    name: 'event-subscription-disabled',
    milestone: 'm6',
    path: `/o/acme/settings/automation/events/${demoId('016', 2)}`,
    mobile: true,
    ready: (page) => page.getByText('Disabled automatically after repeated failures'),
  },
  {
    name: 'event-subscription-new',
    milestone: 'm6',
    path: '/o/acme/settings/automation/events/new',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('textbox', { name: 'Name' }).fill('Team chat');
      await page.getByRole('textbox', { name: 'URL' }).fill('http://10.0.0.8/yoke');
      await page.getByRole('checkbox', { name: 'turn.completed' }).click();
      await page.getByRole('switch', { name: 'Include content' }).click();
      await page.getByRole('button', { name: 'Create subscription' }).click();
      return page.getByText('Must start with https:// and be a public address.');
    },
  },
  {
    name: 'terminal',
    milestone: 'm7',
    path: chat(1),
    mobile: true,
    ready: async (page) => {
      const terminal = await openTerminal(page);
      await enter(page, 'colors');
      return terminal.getByText('Connected', { exact: true });
    },
  },
  {
    name: 'terminal-search',
    milestone: 'm7',
    path: chat(1),
    mobile: true,
    ready: async (page) => {
      const terminal = await openTerminal(page);
      await terminal.getByRole('button', { name: 'Search in the terminal' }).click();
      await terminal.getByRole('textbox', { name: 'Search in the output' }).fill('src');
      return terminal.getByText('2 of 2');
    },
  },
  {
    name: 'terminal-menu',
    milestone: 'm7',
    path: chat(1),
    scope: '[role=menu]',
    mobile: true,
    ready: async (page) => {
      const terminal = await openTerminal(page);
      await terminal.getByRole('button', { name: 'Terminal options' }).click();
      return page.getByRole('menuitemradio', { name: 'When the machine is far away' });
    },
  },
  {
    name: 'terminal-reconnecting',
    milestone: 'm7',
    path: chat(1),
    mobile: true,
    ready: async (page) => {
      const terminal = await openTerminal(page);
      await enter(page, 'drop');
      return terminal.getByText('Reconnecting…');
    },
  },
  {
    name: 'desktop',
    milestone: 'm16',
    path: chat(1),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Desktop', exact: true }).click();
      const desktop = page.getByRole('region', { name: 'Desktop' });
      await desktop.getByRole('application').locator('canvas').waitFor();
      return desktop.getByText('Connected', { exact: true });
    },
  },
  {
    name: 'desktop-asked',
    milestone: 'm16',
    path: `${chat(1)}?desktop=asked`,
    mobile: true,
    ready: async (page) => page.getByText('The agent needs you in the browser'),
  },
  {
    name: 'desktop-held',
    milestone: 'm16',
    path: `${chat(1)}?desktop=asked`,
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Open desktop' }).click();
      const desktop = page.getByRole('region', { name: 'Desktop' });
      await desktop.getByRole('application').locator('canvas').waitFor();
      await desktop.getByRole('button', { name: 'Take control' }).click();
      return desktop.getByRole('button', { name: 'Hand back' });
    },
  },
  {
    name: 'desktop-menu',
    milestone: 'm16',
    path: chat(1),
    scope: '[role=menu]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Desktop', exact: true }).click();
      const desktop = page.getByRole('region', { name: 'Desktop' });
      await desktop.getByRole('application').locator('canvas').waitFor();
      await desktop.getByRole('button', { name: 'More for the desktop' }).click();
      return page.getByRole('menuitem', { name: 'Open in new window' });
    },
  },
  {
    name: 'desktop-window',
    milestone: 'm16',
    path: `${chat(1)}/desktop`,
    mobile: true,
    ready: async (page) => {
      const desktop = page.getByRole('region', { name: 'Desktop' });
      await desktop.getByRole('application').locator('canvas').waitFor();
      return desktop.getByText('Connected', { exact: true });
    },
  },
  {
    name: 'desktop-installing',
    milestone: 'm16',
    path: `${chat(1)}?desktop=installing`,
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Desktop', exact: true }).click();
      return page.getByText('Installing the desktop');
    },
  },
  {
    name: 'desktop-failed',
    milestone: 'm16',
    path: `${chat(1)}?desktop=failed`,
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: 'Desktop', exact: true }).click();
      return page.getByText('This machine cannot show a desktop');
    },
  },
  {
    name: 'ports',
    milestone: 'm7',
    path: chat(1),
    mobile: true,
    ready: async (page) => {
      const panel = await openPorts(page, [
        ['3000', 'Preview of the shop'],
        ['99999', ''],
      ]);
      await panel.getByRole('link', { name: /^Preview of the shop/ }).waitFor();
      return panel.getByText('Enter a number from 1 to 65535.');
    },
  },
  {
    name: 'ports-found',
    milestone: 'm15',
    path: chat(1),
    mobile: true,
    ready: async (page) => (await openPorts(page, [])).getByRole('button', { name: 'Open port 5173' }),
  },
  {
    name: 'ports-menu',
    milestone: 'm15',
    path: chat(1),
    scope: '[role=menu]',
    mobile: true,
    ready: async (page) => {
      const panel = await openPorts(page, [['3000', '']]);
      await panel.getByRole('button', { name: 'More for Port 3000' }).click();
      return page.getByRole('menuitem', { name: 'Make it public…' });
    },
  },
  {
    name: 'ports-qr',
    milestone: 'm15',
    path: chat(1),
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      const panel = await openPorts(page, [['3000', '']]);
      await panel.getByRole('button', { name: 'More for Port 3000' }).click();
      await page.getByRole('menuitem', { name: 'Show a QR code' }).click();
      return page.getByRole('img', { name: /^QR code of/ });
    },
  },
  {
    name: 'ssh-command',
    milestone: 'm15',
    path: chat(1),
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await (await openTab(page, 'Access')).getByRole('button', { name: 'SSH command' }).click();
      return page.getByText(/^ssh -p 2222 /);
    },
  },
  {
    name: 'ssh-access',
    milestone: 'm15',
    path: `${chat(1)}?ssh=open`,
    mobile: true,
    ready: async (page) => {
      const list = (await openTab(page, 'Access')).getByRole('group', { name: 'SSH access' });
      await list.getByRole('button', { name: 'End all SSH access' }).scrollIntoViewIfNeeded();
      return list.getByRole('button', { name: /^End access: Key laptop/ });
    },
  },
  {
    name: 'ssh-with-key',
    milestone: 'm15',
    path: `${chat(1)}?ssh=keys`,
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await (await openTab(page, 'Access')).getByRole('button', { name: 'SSH command' }).click();
      return page.getByText(/^You log in with your SSH key/);
    },
  },
  {
    name: 'ssh-needs-key',
    milestone: 'm15',
    path: `${chat(1)}?ssh=no-key`,
    scope: '[role=dialog]',
    mobile: true,
    ready: async (page) => {
      await (await openTab(page, 'Access')).getByRole('button', { name: 'SSH command' }).click();
      return page.getByText(/^SSH needs a key here/);
    },
  },
  {
    name: 'ssh-keys',
    milestone: 'm15',
    path: '/o/acme/settings/ssh-keys',
    mobile: true,
    ready: (page) => page.getByRole('button', { name: 'Remove laptop' }),
  },
  {
    name: 'terminal-tabs',
    milestone: 'm15',
    path: chat(1),
    mobile: true,
    ready: async (page) => {
      const terminal = await openTerminal(page);
      await terminal.getByRole('button', { name: 'New terminal' }).click();
      return terminal.getByRole('tab', { name: 'Terminal 2', selected: true });
    },
  },
  {
    name: 'terminal-waiting',
    milestone: 'm15',
    path: chat(4),
    mobile: true,
    ready: async (page) => {
      await hold(page, 300);
      await page.getByRole('button', { name: 'Terminal', exact: true }).click();
      return page.getByText('The machine is waking up. The terminal opens as soon as it runs.');
    },
  },
  {
    name: 'ports-paused',
    milestone: 'm7',
    path: chat(4),
    mobile: true,
    ready: async (page) => (await openPorts(page, [])).getByText('Available when the machine runs'),
  },
  {
    name: 'terminal-ended',
    milestone: 'm7',
    path: chat(1),
    mobile: true,
    ready: async (page) => {
      const terminal = await openTerminal(page);
      await enter(page, 'expire');
      return terminal.getByText('The time for this terminal is over');
    },
  },
  {
    name: 'model-menu',
    milestone: 'm9',
    path: chat(1),
    scope: '[role=menu]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: /^Model:/ }).click();
      return page.getByRole('menuitemradio', { name: /^Fake Deep/ });
    },
  },
  {
    name: 'model-effort',
    milestone: 'm11',
    scope: '[role=menu]',
    path: chat(4),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: /^Model:/ }).click();
      await (await belowTheModels(page)).click();
      return page.getByRole('group', { name: 'Effort' });
    },
  },
  {
    name: 'model-more',
    milestone: 'm11',
    scope: '[role=menu]',
    path: chat(4),
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: /^Model:/ }).click();
      await page.getByRole('menuitem', { name: 'More models' }).click();
      return page.getByRole('menuitemradio', { name: /^GPT-5.5/ });
    },
  },
  {
    name: 'mode-menu',
    milestone: 'm9',
    path: chat(1),
    scope: '[role=menu]',
    mobile: true,
    ready: async (page) => {
      await page.getByRole('button', { name: /^Permission mode:/ }).click();
      return page.getByRole('menuitemradio', { name: /^Plan/ });
    },
  },
  {
    name: 'model-locked',
    milestone: 'm9',
    path: chat(2),
    scope: '[role=menu]',
    ready: async (page) => {
      await page.getByRole('button', { name: /^Model:/ }).click();
      return page.getByRole('menuitemradio', { name: /^Fable/ });
    },
  },
  {
    name: 'model-custom',
    milestone: 'm9',
    path: chat(1),
    scope: '[role=dialog]',
    ready: async (page) => {
      await page.getByRole('button', { name: /^Model:/ }).click();
      await page.getByRole('menuitem', { name: 'Another model…' }).click();
      return page.getByRole('textbox', { name: 'Model ID' });
    },
  },
  {
    name: 'terminal-unavailable',
    milestone: 'm7',
    path: chat(4),
    ready: (page) => page.getByRole('button', { name: 'Terminal' }),
  },
];

mkdirSync(OUT, { recursive: true });
const problems = [];

/** Controls that a finger can miss, and fields that make Safari zoom into the page. */
function findSmallControls({ scope, finger, fingerInText }) {
  const root = document.querySelector(scope) ?? document.body;
  const controls = 'a[href], button, input, textarea, select, summary, [role^=menuitem], [role=option]';
  const number = (value) => Number.parseFloat(value) || 0;
  const nameOf = (element) =>
    `${element.tagName.toLowerCase()} "${(element.getAttribute('aria-label') ?? element.textContent ?? '').trim().slice(0, 40)}"`;
  const found = [];
  for (const element of root.querySelectorAll(controls)) {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const hidden =
      !element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
      box.width <= 1 ||
      box.bottom <= 0 ||
      element.closest('[inert], [aria-hidden=true], [data-aria-hidden=true], .xterm') !== null;
    // A link in a sentence is as high as its line, which is fine: there is text around it.
    if (hidden || (element.matches('a') && style.display === 'inline' && style.position === 'static')) {
      const stretched = getComputedStyle(element, '::after').position === 'absolute';
      if (hidden || !stretched) continue;
    }
    let { width, height } = box;
    // What the control reaches beyond its look, and what else answers for it.
    for (const pseudo of ['::before', '::after']) {
      const extra = getComputedStyle(element, pseudo);
      if (extra.content === 'none' || extra.position !== 'absolute') continue;
      width = Math.max(width, number(extra.width));
      height = Math.max(height, number(extra.height));
    }
    for (const label of element.labels ?? []) {
      const around = label.getBoundingClientRect();
      height = Math.max(height, around.height);
      width = Math.max(width, around.width);
    }
    const enough = element.matches('.touch-target-text') ? fingerInText : finger;
    if (Math.round(width) < finger || Math.round(height) < enough) {
      found.push(`${nameOf(element)} is ${Math.round(width)} by ${Math.round(height)} px`);
    }
    const typed = element.matches('textarea, input:not([type=checkbox], [type=radio], [type=file])');
    if (typed && number(style.fontSize) < 16) found.push(`${nameOf(element)} has text of ${style.fontSize}`);
  }
  return [...new Set(found)];
}

async function checkWidth(page, where) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (overflow > 0) problems.push(`${where}: the page scrolls sideways by ${overflow}px`);
  // An overflowing tab strip can hide Access even when the page itself fits.
  const clipped = await page
    .getByRole('tablist', { name: 'Session panel' })
    .evaluateAll((lists) => lists.some((list) => list.scrollWidth > list.clientWidth));
  if (clipped) problems.push(`${where}: the session tabs scroll sideways`);
}

/** The pages of a chat fill the window, and only parts of them scroll. */
async function checkHeight(page, where) {
  if (!/\/o\/[^/]+\/(new\b|sessions\/.)/.test(page.url())) return;
  const { over, top } = await page.evaluate(() => {
    const { scrollHeight, clientHeight, scrollTop } = document.scrollingElement;
    return { over: scrollHeight - clientHeight, top: scrollTop };
  });
  if (over > 0) problems.push(`${where}: the page is higher than the window by ${over}px`);
  if (top > 0) problems.push(`${where}: the page has scrolled by ${top}px`);
}

async function check(
  browser,
  {
    name,
    path,
    ready,
    signedOut,
    silentVendor,
    awsEnded,
    scope,
    mobile,
    height,
    pictureAt,
    milestone = 'm1',
  },
  colorScheme,
  size,
) {
  const where = `${name} ${colorScheme} ${size}`;
  const { viewport, ...device } = SIZES[size];
  const context = await browser.newContext({
    ...device,
    viewport: height && size === 'mobile' ? { width: 375, height } : viewport,
    colorScheme,
  });
  if (signedOut) {
    await context.addInitScript(() => sessionStorage.setItem('yoke-demo-signed-out', '1'));
  }
  if (silentVendor) {
    await context.addInitScript(() => sessionStorage.setItem('yoke-demo-silent-vendor', '1'));
  }
  if (awsEnded) {
    await context.addInitScript(() => sessionStorage.setItem('yoke-demo-aws-ended', '1'));
  }
  const page = await context.newPage();
  page.on('console', (message) => {
    // Pictures of what is drawn with WebGL are slow, which it says too.
    if (/GPU stall due to ReadPixels/.test(message.text())) return;
    if (['error', 'warning'].includes(message.type())) problems.push(`${where}: console: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`${where}: ${error.message}`));
  try {
    await page.goto(WEB_URL + path);
    // Stands in for the system font of a real desktop.
    await page.addStyleTag({ content: ':root { --font-family-sans: Inter; }' });
    await (await ready(page, { isTouch: Boolean(device.hasTouch) })).waitFor({ timeout: 20_000 });
    await settled(page);
    await checkWidth(page, where);
    await checkHeight(page, where);
    if ((await page.locator('[data-token=fence]').count()) > 0) {
      for (const drift of await caretDrift(page)) problems.push(`${where}: the caret drifts: ${drift}`);
    }
    // A long title must not push the marks and menus of all sessions out of sight.
    const wide = await page.evaluate(() =>
      [...document.querySelectorAll('nav[aria-label=Main] *')]
        .filter((element) => getComputedStyle(element).overflowY === 'auto')
        .some((element) => element.scrollWidth > element.clientWidth),
    );
    if (wide) problems.push(`${where}: the sidebar scrolls sideways`);
    if (device.hasTouch) {
      const small = await page.evaluate(findSmallControls, {
        scope: scope ?? 'body',
        finger: FINGER,
        fingerInText: FINGER_IN_TEXT,
      });
      for (const control of small) problems.push(`${where}: ${control}`);
    }
    await page.addScriptTag({ path: AXE_PATH });
    const violations = await withoutMotion(page, () =>
      page.evaluate(
        // Its messages to frames without an origin are errors for the browser. Frames are looked at below.
        async (scope) => (await axe.run(scope, { iframes: false })).violations,
        scope ?? 'html',
      ),
    );
    for (const { id, nodes } of violations) {
      for (const node of nodes) problems.push(`${where}: ${id}: ${node.html}\n    ${node.failureSummary}`);
    }
    // From the page above, axe never sees what is in a frame. In the demo we wrote that too.
    for (const element of await page.locator('iframe[title^="Preview of"]').elementHandles()) {
      const frame = await element.contentFrame();
      await frame.evaluate(AXE);
      const inside = await frame.evaluate(async () => (await axe.run()).violations);
      for (const { id, nodes } of inside) {
        for (const node of nodes) problems.push(`${where}: in the frame: ${id}: ${node.html}`);
      }
      console.error(`${where}: looked into the frame`);
    }
    console.error(`${where}: ${violations.length} axe violations`);
  } catch (error) {
    problems.push(`${where}: ${error.message}`);
  }
  if (['desktop', 'laptop', 'compact'].includes(size) || (mobile && size === 'mobile')) {
    const pixels = await page.screenshot({ animations: 'disabled' });
    // 256 colours are enough here and make the committed files much smaller.
    await sharp(pixels)
      .png({ palette: true })
      .toFile(`${OUT}/${milestone}-${name}-${colorScheme}-${size}.png`);
  } else if (size === 'tablet' && process.env.VISUAL_TABLET) {
    // To look at, not to commit: the directory of the pictures has none of them.
    await page.screenshot({ path: `${OUT}/tablet/${name}.png`, animations: 'disabled' });
  }
  if (size === 'mobile') {
    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      // What follows the size of something, such as the line below a tab, does so in the next frame.
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      await checkWidth(page, `${where} at ${width}px`);
      await checkHeight(page, `${where} at ${width}px`);
      if (pictureAt === width) {
        await page.screenshot({ path: `${OUT}/${milestone}-${name}-${colorScheme}-${width}.png` });
      }
    }
  }
  await context.close();
}

const wanted = process.argv.slice(2);
const isWanted = ({ name }) => wanted.length === 0 || wanted.some((part) => name.includes(part));
const jobs = [];
const looks = (process.env.VISUAL_ONLY ?? '').split(',');
for (const colorScheme of ['light', 'dark']) {
  for (const size of Object.keys(SIZES)) {
    if (!looks.some((look) => `${colorScheme} ${size}`.includes(look))) continue;
    // The colours of a tablet are those of the others.
    if (size === 'tablet' && colorScheme === 'dark') continue;
    for (const page of PAGES) {
      // `only` is for what the other size does not have, such as the sidebar beside the page.
      if (['laptop', 'compact'].includes(size) && !page[size]) continue;
      if (isWanted(page) && (!page.only || page.only === size)) jobs.push([page, colorScheme, size]);
    }
  }
}

// One part of all pages, such as "2/3", for several computers.
const [part, parts] = (process.env.VISUAL_PART || '1/1').split('/').map(Number);
jobs.splice(0, jobs.length, ...jobs.filter((_, index) => index % parts === part - 1));
console.error(`${jobs.length} pages, part ${part} of ${parts}`);

if (process.env.VISUAL_TABLET) mkdirSync(`${OUT}/tablet`, { recursive: true });
const browser = await chromium.launch();
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await check(browser, ...job);
  }),
);
await browser.close();
// Alone, because pages that are checked at the same time would take the processor. Only with all pages.
if (part === 1 && wanted.length === 0) problems.push(...(await measureFrames()));

for (const problem of problems.sort()) console.error(problem);
console.error(problems.length === 0 ? 'No problems found' : `${problems.length} problems found`);
process.exitCode = problems.length === 0 ? 0 : 1;
