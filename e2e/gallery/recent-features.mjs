// Steps of the walk-through that stand beside the others: compacting, deleting, ports, the servers of
// plugins, names, notes and values. The first four run at the same time, each as somebody of its own.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL } from 'node:url';
import {
  button,
  call,
  content,
  done,
  log,
  look,
  open,
  problems,
  readTerminal,
  send,
  signIn,
  startSession,
  WEB_URL,
} from './real-browser.mjs';
import { closePanel, openRow, openTab } from './session-panel.mjs';

const START = 60_000;
/** A page waits this long for its server to come back: `SERVER_GRACE_SECONDS` of the domain. */
const SERVER_GRACE = 30_000;
const KEPT = /^Conversation compacted/;

export async function recentFeatures(browser, admin) {
  // Off by default. Only the one who tries ports has any.
  await call(admin, 'PUT', '/settings', {
    scope: 'organization',
    changes: [{ key: 'access.publicPortsEnabled', value: true }],
  });
  await Promise.all([
    flow(browser, admin, 'compaction', compaction),
    flow(browser, admin, 'deletion', deletion),
    flow(browser, admin, 'ports', ports),
    flow(browser, admin, 'plugins', plugins),
  ]);
}

/**
 * Invites somebody from deploy/dex/config.yaml and does what they do. When it breaks, the others go on, and
 * the report has the step and a picture of it.
 */
async function flow(browser, admin, user, walk) {
  let page;
  let at = 'the invitation';
  const step = async (what, work) => {
    at = what;
    const result = await work();
    done(`${user}: ${what}`);
    return result;
  };
  try {
    await call(admin, 'POST', '/invitations', { email: `${user}@example.test`, role: 'member' });
    page = await signIn(browser, user);
    await walk(page, step, browser);
  } catch (error) {
    problems.push(`${user}, at "${at}": ${error.stack}`);
    if (page) await look(page, `failed-${user}`).catch(() => undefined);
  } finally {
    await page?.context().close();
  }
}

const rested = (page) => button(page, 'Send').waitFor({ timeout: START });

async function compaction(page, step) {
  const markers = button(log(page), KEPT);
  await step('a first turn, with something to remember', async () => {
    await startSession(page, '/remember colour=teal', { title: 'Compacted' });
    await log(page)
      .getByText(/^Remembered/)
      .waitFor({ timeout: START });
    await rested(page);
  });
  await step('/compact is chosen from the list, with what to keep', async () => {
    const input = page.getByRole('textbox', { name: 'Message' });
    await input.click();
    await page.keyboard.type('/comp');
    await page
      .getByRole('listbox', { name: 'Commands' })
      .getByRole('option', { name: /^\/compact/ })
      .click();
    await page.keyboard.type('the colour');
    assert.equal(await input.inputValue(), '/compact the colour');
    await page.keyboard.press('Enter');
    await markers.waitFor();
    assert.match(await markers.innerText(), /on request, 180K to 6K tokens$/);
    await markers.click();
    await log(page).getByText('Kept: the colour').waitFor();
    await rested(page);
    await look(page, 'm25-real-compacted');
  });
  await step('/compact alone', async () => {
    await send(page, '/compact');
    await markers.nth(1).waitFor();
    await rested(page);
  });
  await step('the harness compacts by itself in a turn that goes on', async () => {
    await send(page, '/autocompact\nGo on');
    await button(log(page), /^Conversation compacted: automatic, the context was full/).waitFor();
    await log(page).getByText('Echo: Go on').waitFor();
    await rested(page);
  });
  await step('the next turn is of the same conversation, and a reload shows all markers', async () => {
    await send(page, '/recall colour');
    await log(page).getByText('teal', { exact: true }).waitFor();
    await rested(page);
    await page.reload();
    await log(page).getByText('teal', { exact: true }).waitFor();
    assert.equal(await markers.count(), 3);
  });
}

async function deletion(page, step) {
  const list = content(page).getByRole('list', { name: 'Sessions' });
  const notice = content(page).getByText(/^Removing what is left of/);
  const gone = async () => {
    await notice.waitFor({ timeout: START });
    await notice.waitFor({ state: 'detached', timeout: START });
  };
  const address = await step('a session with a machine', async () => {
    await startSession(page, 'To be deleted', { title: 'To be deleted' });
    await log(page).getByText('Echo: To be deleted').waitFor({ timeout: START });
    await rested(page);
    return page.url();
  });
  await step('it is deleted from its menu, after a question', async () => {
    await page.goto(`${WEB_URL}/o/acme/sessions`);
    const row = list.getByRole('listitem').filter({ hasText: 'To be deleted' });
    await row.hover();
    await button(row, 'More options for To be deleted').click();
    await page.getByRole('menuitem', { name: 'Delete session…' }).click();
    const question = page.getByRole('alertdialog', { name: 'Delete this session?' });
    await question.getByText('This cannot be undone.').waitFor();
    await button(question, 'Delete session').click();
    await row.waitFor({ state: 'detached' });
  });
  await step('the page says that the machine is going, until it is gone', gone);
  await step('its address says that there is no such session', async () => {
    await page.goto(address);
    await page.getByRole('heading', { name: 'Session not found' }).waitFor();
  });
  await step('the sessions of every page are selected and deleted', async () => {
    // One more than a page has. Without a message they have no machine.
    const { items } = await call(page, 'GET', '/projects');
    const create = (number) =>
      call(page, 'POST', '/sessions', {
        ...{ projectId: items[0].id, harness: 'fake', title: `Many ${number}` },
      });
    await Promise.all(Array.from({ length: 26 }, (_, number) => create(number)));
    await page.goto(`${WEB_URL}/o/acme/sessions`);
    await list.getByRole('listitem').nth(24).waitFor();
    await button(page, 'Select').click();
    await page.getByRole('checkbox', { name: 'Select all shown' }).click();
    await page.getByText('25 selected', { exact: true }).waitFor();
    await button(page, 'Select all on every page').click();
    await page.getByText('26 selected', { exact: true }).waitFor();
    await look(page, 'm25-real-select-all');
    await button(page.getByRole('region', { name: 'Selected sessions' }), 'Delete').click();
    await button(page.getByRole('alertdialog'), 'Delete 26 sessions').click();
    await page.getByText('26 sessions deleted').waitFor({ timeout: START });
    await content(page).getByText('No sessions yet').waitFor();
  });
}

async function ports(page, step, browser) {
  // The machines of the local provider share their ports.
  const port = 20_000 + Math.floor(Math.random() * 10_000);
  const name = `Port ${port}`;
  const server = `require("http").createServer((q,s)=>{s.setHeader("content-type","text/html");s.end("<!doctype html><html lang=en><title>t</title><h1>Served</h1>")}).listen(${port},"127.0.0.1",()=>console.log("up-"+6*7))`;
  const prompt = page.getByRole('region', { name: 'Terminal' }).locator('.xterm-helper-textarea');
  const type = async (text) => {
    await prompt.focus();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  let list;
  const row = () => list.getByRole('listitem').filter({ hasText: name });
  const openIt = async () => {
    const [tab] = await Promise.all([
      page.context().waitForEvent('page'),
      button(list, `Open port ${port}`).click({ timeout: START }),
    ]);
    await tab.getByRole('heading', { name: 'Served' }).waitFor({ timeout: START });
    const { origin } = new URL(tab.url());
    await tab.close();
    return origin;
  };
  await step('a server that starts in the terminal shows up and is opened', async () => {
    await startSession(page, 'Hello', { title: 'With a server' });
    await log(page).getByText('Echo: Hello').waitFor({ timeout: START });
    await button(page, 'Terminal').click();
    const terminal = page.getByRole('region', { name: 'Terminal' });
    await terminal.getByText('Connected', { exact: true }).waitFor({ timeout: START });
    const printed = await readTerminal(page);
    await type(`node -e '${server}'`);
    await printed.getByText('up-42', { exact: true }).waitFor();
    list = (await openTab(page, 'Access')).getByRole('region', { name: 'Ports' });
  });
  const origin = await step('it opens in a tab of its own, and is private', async () => {
    const at = await openIt();
    await row().getByText('Private', { exact: true }).waitFor();
    return at;
  });
  await step('it is made public, and a stranger sees it', async () => {
    await button(row(), `More for ${name}`).click();
    await page.getByRole('menuitem', { name: 'Make it public…' }).click();
    await button(page.getByRole('alertdialog', { name: `Make ${name} public?` }), 'Make it public').click();
    await row().getByText('Public', { exact: true }).waitFor();
    const stranger = await open(browser, 'stranger');
    await stranger.goto(origin);
    await stranger.getByRole('heading', { name: 'Served' }).waitFor();
    await stranger.context().close();
  });
  await step('when the server stops, its row says so and then leaves', async () => {
    await prompt.focus();
    await page.keyboard.press('Control+c');
    await row().getByText('Not listening').waitFor();
    await look(page, 'm25-real-port-stopped');
    await button(list, `More for ${name}`).waitFor({ state: 'detached', timeout: SERVER_GRACE + START });
  });
  await step('when it is back after that, it is private again', async () => {
    await type(`node -e '${server}'`);
    await openIt();
    await row().getByText('Private', { exact: true }).waitFor();
    assert.equal(await row().getByText('Public', { exact: true }).count(), 0);
  });
}

async function plugins(page, step) {
  const named = 'walk-files';
  const settings = `${WEB_URL}/o/acme/settings/plugins`;
  await step('a plugin whose server needs a sign-in is added', async () => {
    const folder = join(mkdtempSync(join(tmpdir(), 'plugin-')), named);
    mkdirSync(join(folder, '.claude-plugin'), { recursive: true });
    const write = (path, value) => writeFileSync(join(folder, path), JSON.stringify(value));
    write('.claude-plugin/plugin.json', { name: named, description: 'Synthetic', version: '1' });
    write('.mcp.json', { mcpServers: { files: { type: 'http', url: 'http://oauth-mcp:8719/mcp' } } });
    await page.goto(`${settings}/new`);
    await page.getByRole('radio', { name: 'Upload' }).click();
    await page.getByLabel('Choose a folder').setInputFiles(folder);
    const form = page.getByRole('form', { name: `Add ${named}` });
    await form.getByText('Needs a sign-in. You can do that after this.').waitFor();
    const word = form.getByRole('checkbox', { name: 'I have seen what it runs' });
    if (await word.isVisible()) await word.click();
    await button(form, 'Add plugin').click();
    await page.waitForURL(/\/plugins\/[0-9a-f-]{36}$/);
  });
  const warning = page.getByRole('alert').filter({ hasText: 'This plugin is not ready' });
  const plugin = page.url();
  await step('its page says what is missing and leads there', async () => {
    await warning.getByText('Not ready', { exact: true }).waitFor();
    await look(page, 'm25-real-plugin-not-ready');
    await warning.getByRole('link', { name: /^Sign in to/ }).click();
    await button(page, 'Sign in').click();
    await page.getByRole('textbox', { name: 'Login' }).fill('plugins');
    await button(page, 'Sign in').click();
    await page.getByText('You are signed in').waitFor();
    await page.goto(plugin);
    await page.getByRole('heading', { level: 1, name: named }).waitFor();
    await page.getByText('Ready', { exact: true }).first().waitFor();
    assert.equal(await warning.count(), 0);
  });
  await step('a session with the plugin has its server, which nobody can take away', async () => {
    await startSession(page, 'Hello', {
      title: 'With a plugin',
      prepare: async () => {
        await button(page, /^Plugins:/).click();
        await page.getByRole('checkbox', { name: named, exact: true }).click();
        await page.keyboard.press('Escape');
      },
    });
    await log(page).getByText('Echo: Hello').waitFor({ timeout: START });
    const servers = (await openRow(page, 'Connectors')).getByRole('list', { name: 'MCP servers of plugins' });
    await servers.getByText(`Required by ${named}`).waitFor();
    const box = servers.getByRole('checkbox');
    assert.equal(await box.getAttribute('aria-disabled'), 'true');
    for (const attempt of [() => box.click({ force: true }), () => box.press('Space')]) {
      await attempt();
      assert.equal(await box.getAttribute('aria-checked'), 'true');
    }
    await look(page, 'm25-real-plugin-locked');
    await button(servers, `Remove the plugin ${named}`).click();
    const question = page.getByRole('alertdialog', { name: `Remove ${named}?` });
    await button(question, 'Remove').click();
    await servers.waitFor({ state: 'detached' });
    // The server told of it, and the page did not only forget it.
    await page.reload();
    const connectors = await openRow(page, 'Connectors');
    assert.equal(await connectors.getByText(`Required by ${named}`).count(), 0);
    await closePanel(page);
  });
}

/** After the steps of the connector "Marker", in whose session the member is. */
export async function renameConnector(admin, member) {
  const session = member.url();
  const connector = admin.url();
  const rename = async (from, to) => {
    const dialog = admin.getByRole('dialog', { name: `Rename ${from}` });
    await dialog.getByRole('textbox', { name: 'Name' }).fill(to);
    await button(dialog, 'Rename').click();
    await admin.getByText(`${from} is now called ${to}`).first().waitFor();
  };
  await button(admin, 'Rename').click();
  await rename('Marker', 'Team marker');
  await admin.getByRole('heading', { level: 1, name: 'Team marker' }).waitFor();
  await admin.goto(`${WEB_URL}/o/acme/settings/connectors`);
  await button(admin, 'More options for Team marker').click();
  await admin.getByRole('menuitem', { name: 'Rename…' }).click();
  await rename('Team marker', 'Lighthouse');
  await admin.goto(connector);
  await admin.getByRole('heading', { level: 1, name: 'Lighthouse' }).waitFor();
  await content(admin)
    .getByText(/\bmarker\b/)
    .first()
    .waitFor();

  await member.goto(connector);
  await member.getByRole('heading', { level: 1, name: 'Lighthouse' }).waitFor();
  assert.equal(await button(member, 'Rename').count(), 0);
  await member.goto(`${WEB_URL}/o/acme/new`);
  await button(member, /^Connectors:/).click();
  await member.getByRole('checkbox', { name: 'Lighthouse', exact: true }).waitFor();
  await member.keyboard.press('Escape');
  await member.goto(session);
  const row = await openRow(member, 'Connectors');
  await row.getByRole('checkbox', { name: 'Lighthouse', exact: true }).waitFor();
  assert.equal(await row.getByRole('checkbox', { name: /marker/i }).count(), 0);
  await look(member, 'm25-real-connector-renamed');
  done('an admin renamed a connector on its page and in the list, and a member saw the name everywhere');
}

/** In the session of `secrets`, from which the value was taken away again. */
export async function valuesInTerminal(member) {
  // Below the answer of each turn.
  const tokens = log(member).getByRole('button', { name: /tokens/ });
  const turns = await tokens.count();
  assert.ok(turns > 0);
  const connections = await openRow(member, 'Connections');
  await connections.getByText('A change is on the machine within seconds.').waitFor();
  const box = connections.getByRole('checkbox', { name: /^BROWSER_VALUE/ });
  await button(member, 'Terminal').click();
  const terminal = member.getByRole('region', { name: 'Terminal' });
  await terminal.getByText('Connected', { exact: true }).waitFor({ timeout: START });
  const printed = await readTerminal(member);
  /**
   * Asks again and again, because a change needs a moment to get to the machine. Each time a new shell, since
   * the one of this machine reads the values only when it starts (bash and zsh do before each command).
   */
  const until = async (state) => {
    const deadline = Date.now() + 15_000;
    for (let asked = 1; ; asked++) {
      await terminal.locator('.xterm-helper-textarea').focus();
      await member.keyboard.type('exec sh');
      await member.keyboard.press('Enter');
      await member.keyboard.type(`echo "${state.slice(0, 1)}$((${asked}))-\${BROWSER_VALUE:+there}."`);
      await member.keyboard.press('Enter');
      const answer = printed.getByText(new RegExp(`^${state.slice(0, 1)}${asked}-(there)?\\.$`));
      await answer.waitFor();
      if ((await answer.innerText()).includes('there') === (state === 'there')) return;
      assert.ok(Date.now() < deadline, `in the terminal the value was not ${state} in time`);
      await member.waitForTimeout(250);
    }
  };
  await until('absent');
  await box.click();
  await connections.getByText('Values are on the whole machine: in turns, the terminal').waitFor();
  await until('there');
  await look(member, 'm25-real-value-in-terminal');
  await box.click();
  await until('absent');
  assert.equal(await tokens.count(), turns);
  await button(member, 'Close all terminals').or(button(member, 'Close the terminal')).first().click();
  done('a value came to the terminal and went away again, without a turn');
}

const NOTE =
  'For heavy builds and long test runs, and for nothing else, because it costs more while it runs: sandboxes/with-a-very-long-name-that-has-no-space-in-it-at-all';

/** An admin writes a note on a provider, and a member reads it where they choose one, also on a phone. */
export async function noteOnProvider(admin, member, { id, name }) {
  await admin.goto(`${WEB_URL}/o/acme/settings/providers/${id}`);
  await button(admin, 'Add a note').click();
  const dialog = admin.getByRole('dialog', { name: `Note on ${name}` });
  await dialog.getByRole('textbox', { name: 'Note' }).fill(NOTE);
  await button(dialog, 'Save').click();
  await button(admin, 'Edit note').waitFor();

  const session = member.url();
  const size = member.viewportSize();
  await member.setViewportSize({ width: 360, height: 740 });
  await member.goto(`${WEB_URL}/o/acme/new`);
  await button(member, /^Compute provider:/).click();
  const option = member.getByRole('option', { name: new RegExp(name) });
  await option.getByText(NOTE).waitFor();
  // Below it, what the machines of this provider are. Only a provider in the cloud has a size to show.
  await option.getByText(/Isolation:/).waitFor();
  const { inside, sideways } = await option.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    const page = globalThis.document.documentElement;
    return {
      inside: left >= 0 && right <= page.clientWidth && element.scrollWidth <= element.clientWidth,
      sideways: page.scrollWidth - page.clientWidth,
    };
  });
  assert.deepEqual({ inside, sideways }, { inside: true, sideways: 0 });
  await look(member, 'm25-real-provider-note', '[role=dialog]');
  await member.keyboard.press('Escape');
  await member.setViewportSize(size);
  await member.goto(session);
  done('an admin wrote a note on a provider, and a member read it on a phone');
  return NOTE;
}
