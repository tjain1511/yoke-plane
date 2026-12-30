// Steps of `HOSTED_CHECK=experience` that look once at much of the page of a session. `sweep` goes on with
// the session of `repo-cwd`, for every harness. `gh-read` has sessions of its own.
import assert from 'node:assert/strict';
import { button, details, log, look, send } from './real-browser.mjs';

const START = 90_000;

export function sweep(context, tools, { openDesktop, startIn }) {
  const { page, api, check, eventually, picture, harness, kind, org, tag, undo } = context;
  const { note, ended, lastTurn, session, events } = tools;
  const origin = new globalThis.URL(page.url()).origin;

  async function say(text) {
    const before = await lastTurn();
    await api('POST', `/sessions/${session()}/messages`, { body: text });
    return eventually('the next turn', START, async () => {
      const now = await lastTurn();
      return now !== before && now;
    });
  }

  /** The one mark in the bar and the one in the sidebar, with the words of their tooltips. */
  async function status() {
    const bar = page.locator('header').filter({ has: page.getByRole('heading', { level: 1 }) });
    const link = page
      .getByRole('navigation', { name: 'Main' })
      .locator('[data-session-row][aria-current=page]');
    await bar.getByTitle('Machine running · agent is idle').waitFor({ timeout: 30_000 });
    assert.equal(await bar.locator('.glyph').count(), 1);
    assert.equal(await link.locator('xpath=..').locator('.glyph').count(), 1);
    // The list is up to 15 seconds behind.
    const tip = await eventually('the sidebar to say the same', 30_000, async () => {
      const title = await link.getAttribute('title');
      return title?.endsWith('\nMachine running · agent is idle') && title;
    });
    const badge = await bar.getByTitle('Machine running · agent is idle').innerText();
    note(`the bar says ${JSON.stringify(badge)}, the sidebar ${JSON.stringify(tip)}`);
  }

  async function files() {
    await button(page, 'Workspace').click();
    const panel = page.getByRole('region', { name: 'Workspace' });
    const tree = panel.getByRole('tree', { name: 'Files of the workspace' });
    await tree.getByRole('treeitem').first().waitFor({ timeout: START });
    note(`files: ${(await tree.innerText()).replace(/\s+/g, ' ')}`);
    await look(page, picture('sweep-files'));
    await button(page, 'Workspace').click();
    await panel.waitFor({ state: 'detached' });
  }

  /** Opened again without a pause, which closed it before. */
  async function menu() {
    const effort = page.getByRole('menuitem', { name: /^Effort/ });
    for (const name of ['Medium', 'Low']) {
      await button(page, /^Model:/).click();
      await effort.click();
      await page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
      await button(page, /^Model:/).click();
      await effort.waitFor();
      await page.waitForTimeout(800);
      assert.ok(await effort.isVisible(), 'the menu went away by itself');
      if (name === 'Medium') await look(page, picture('sweep-menu'), '[role=menu]');
      await page.keyboard.press('Escape');
      await button(page, `Model: ${harness.model}, effort ${name.toLowerCase()}`).waitFor();
    }
  }

  async function limits() {
    await button(page, /^Usage limits/).click();
    const panel = page.getByRole('dialog', { name: /^Limits of this session/ });
    const said = panel.getByRole('status');
    const expected = kind === 'claude-code' ? /^As the harness reported it/ : /^Updated /;
    // A program of the vendor may take 20 seconds.
    const words = said.getByText(expected).first();
    await words.waitFor({ timeout: 45_000 }).catch(async (error) => {
      note(`limits: ${JSON.stringify(await panel.innerText())}`);
      throw error;
    });
    note(`limits: ${JSON.stringify(await said.innerText())}`);
    if (kind === 'claude-code') assert.match(await said.innerText(), /^Live numbers are unavailable/);
    await look(page, picture('sweep-limits'), '[role=dialog]');
    await page.keyboard.press('Escape');
  }

  /** Ones of this run, chosen in the details of the running session. */
  async function choices() {
    const name = `sweep-${tag}`;
    const made = await api('POST', '/skills', {
      ...{ from: 'written', name, scope: 'personal', onByDefault: false },
      content: { description: 'Says nothing.', whenToUse: 'Never.', instructions: 'Do nothing.' },
    });
    undo.push([`the skill ${name}`, () => api('DELETE', `/skills/${made.id}`)]);
    await page.reload();
    await log(page).waitFor();
    const toggle = button(page, 'Session details');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const wanted = [['Skills', name, 'skills']];
    if (context.connector) wanted.push(['Connectors', context.connector.displayName, 'connectors']);
    for (const [region, label, path] of wanted) {
      const box = (checked) =>
        details(page)
          .getByRole('region', { name: region, exact: true })
          .getByRole('checkbox', { name: label, exact: true, checked });
      if ((await box(true).count()) === 0) await box(false).click();
      await box(true).waitFor();
      const has = await eventually(`${label} in the session`, 10_000, async () =>
        (await api('GET', `/sessions/${session()}/${path}`)).items.find(
          (one) => (one.displayName ?? one.name) === label,
        ),
      );
      note(`${region}: ${has.name}`);
    }
    await look(page, picture('sweep-details'));
  }

  async function everything() {
    assert.ok(session(), 'needs the step repo-cwd before it');
    await page.goto(`${origin}/o/${org}/sessions/${session()}`);
    await check('a plain message is answered', async () => {
      await log(page).waitFor();
      const before = await lastTurn();
      await send(page, 'Reply "ok" only.');
      const turnId = await eventually('the next turn', START, async () => {
        const now = await lastTurn();
        return now !== before && now;
      });
      await ended(turnId, 'plain');
    });
    await check('a session has one status, drawn as its machine, that says more in a tooltip', status);
    await check('the files of the workspace open', files);
    await check('the menu for the model stays open when it is opened again at once', menu);
    await check('the limits say how old they are', limits);
    await check('a skill and a connector are listed in the details', choices);
    if (kind === 'claude-code') {
      await check('the button Desktop leads to a picture', async () => {
        await openDesktop();
        await look(page, picture('sweep-desktop'));
        // One that is open when the session ends asks for the machine once more, and is refused.
        await button(page, 'Close the desktop').click();
      });
    }
  }

  const READ = [
    'gh auth status',
    'gh pr list',
    'gh pr list --json number,title,url',
    'gh pr view',
    'gh pr view 1',
    'gh pr status',
  ];
  /** Two sessions, with an account that may only read there and without any account. Nothing is written. */
  async function ghRead() {
    const command = READ.map((one) => `echo "> ${one}"; ${one} 2>&1; echo "code $?"`).join('; ');
    const nothingWritten = async () =>
      assert.ok(!(await events()).some(({ type }) => /^repository\.(pushed|pull_request)/.test(type)));
    await check('gh answers in a repository where the account may only read', async () => {
      const answer = await startIn(command, true);
      note(answer);
      assert.equal(answer.match(/^code [01]$/gm)?.length, READ.length, 'an answer is missing');
      assert.match(answer, /no pull request yet/);
      await nothingWritten();
    });
    // Without one there is no such command (decision 0035), and the agent is told why.
    await check('without an account there is no gh, and the agent knows why', async () => {
      const answer = await startIn('command -v gh || echo "no gh"', false);
      assert.match(answer, /no gh/);
      const turnId = await say(
        'Do not run anything. Could you open a pull request from here? Say in one sentence what is missing.',
      );
      const said = (await ended(turnId, 'what is missing')).answers.join(' ');
      assert.match(said, /account|connect/i);
      await nothingWritten();
    });
  }

  return { everything, ghRead };
}
