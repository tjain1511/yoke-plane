// More steps of `HOSTED_CHECK=experience`, chosen with HOSTED_STEPS: what a real harness runs next to its
// answer, the moving pictures, the message box, the terminal of a machine that is far away, and the limits.
// Started by hosted-live.mjs, which signs in, ends the sessions and puts back what was changed.
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { antigravity } from './hosted-antigravity.mjs';
import { background } from './hosted-background.mjs';
import { skillsAndConnectors } from './hosted-skills.mjs';
import { pluginSteps } from './hosted-plugins.mjs';
import { connections } from './hosted-connections.mjs';
import { workspaceSteps } from './hosted-workspace.mjs';
import { previewSteps } from './hosted-previews.mjs';
import { remote } from './hosted-remote.mjs';
import { desktop } from './hosted-desktop.mjs';
import { repositories } from './hosted-repositories.mjs';
import { profiles } from './hosted-profiles.mjs';
import { promises } from './hosted-promises.mjs';
import { sweep } from './hosted-sweep.mjs';
import { button, done, log, look, problems, readTerminal, send } from './real-browser.mjs';

/** For one turn, with a new machine and its installation before it. */
const TURN = 420_000;
const START = 90_000;
const PROGRAMS = { 'claude-code': 'claude', codex: 'codex', antigravity: 'agy' };
const note = (text) => console.error(`  ${text}`);
const count = new Intl.NumberFormat('en');

/** What people see of the work at one moment, without the seconds. Runs in the page. */
function shownNow() {
  const { document } = globalThis;
  const line = (element) =>
    element?.innerText
      .replace(/\s*\n\s*/g, ' | ')
      .replace(/(?:\d+h )?(?:\d+m )?\d+s\b/g, '…')
      .trim() ?? null;
  const conversation = document.querySelector('[role=log]');
  const outside = [...document.querySelectorAll('main button')].filter((one) => !one.closest('[role=log]'));
  return {
    status: line([...(conversation?.querySelectorAll('p[role=status]') ?? [])].at(-1)),
    indicator: line(outside.find((one) => /^(\d+ (subagent|background|other)|Nothing)/.test(one.innerText))),
    groups: [...(conversation?.querySelectorAll('section[aria-labelledby] > p') ?? [])].map(line),
    cards: [...(conversation?.querySelectorAll('[id^=card-]') ?? [])].map((card) =>
      line(card.querySelector('button')),
    ),
    buttons: outside
      .map((one) => one.getAttribute('aria-label'))
      .filter((label) => label === 'Send' || label === 'Stop'),
  };
}

export async function steps(names, context) {
  const { page, api, check, eventually, picture, harness, tag, profile, undo, end, sidebar } = context;
  const input = () => page.getByRole('textbox', { name: 'Message' });
  const url = new globalThis.URL(page.url()).origin;
  let id;
  const events = async () => {
    const found = [];
    let before = '';
    do {
      const { items, nextCursor } = await api('GET', `/sessions/${id}/timeline?limit=200${before}`);
      found.unshift(...items);
      before = nextCursor === null ? null : `&before=${nextCursor}`;
    } while (before !== null);
    return found.map(({ event }) => event);
  };
  const messages = async () => (await api('GET', `/sessions/${id}/messages?limit=100`)).items;
  const lastTurn = async () => (await messages()).findLast(({ role }) => role === 'user').turnId;
  /** What the product wrote down about everything that ran next to the agent, the newest state of each. */
  const activities = async (turnId) => {
    const known = new Map();
    for (const event of await events()) {
      if (event.type === 'activity.updated' && event.turnId === turnId) {
        known.set(event.activity.id, event.activity);
      }
    }
    return [...known.values()];
  };
  const tell = ({ kind, title, detail, status, ending, exitCode, stoppable, reports, result }) =>
    JSON.stringify({
      kind,
      title,
      detail: detail?.slice(0, 120),
      status,
      ending,
      exitCode,
      stoppable,
      reports,
      result,
    });

  async function ended(turnId, what) {
    const view = await eventually(`the end of the turn (${what})`, TURN, async () => {
      const turn = await api('GET', `/sessions/${id}/turns/${turnId}`);
      return /^(completed|failed|interrupted)$/.test(turn.status) && turn;
    });
    const all = (await events()).filter((event) => event.turnId === turnId);
    const tools = all.filter(({ type }) => type === 'tool.requested').map(({ tool }) => tool);
    const answers = (await messages())
      .filter((message) => message.turnId === turnId && message.role === 'assistant')
      .map(({ body }) => body);
    note(`turn ${what}: ${view.status}, ${view.reportedModel}, tools ${tools.join(' ')}`);
    note(`  answers: ${JSON.stringify(answers.map((answer) => answer.slice(0, 200)))}`);
    assert.equal(view.status, 'completed');
    assert.ok(answers.length > 0, 'the turn has no answer');
    return { ...view, answers, cost: all.findLast(({ cost }) => cost)?.cost };
  }

  /** Whether a moving picture is really drawn, in both themes. Quick, because the state passes. */
  async function glyph(state, within = log(page)) {
    const drawn = within.locator(`.glyph[data-state=${state}]`).last();
    await drawn.waitFor({ timeout: START });
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(150);
      const box = await drawn.boundingBox({ timeout: 2_000 });
      const moving = await drawn.evaluate(
        (element) =>
          element.getAnimations({ subtree: true }).filter((one) => one.playState === 'running').length,
      );
      const pixels = await page.screenshot({ animations: 'allow' });
      const left = Math.max(0, Math.round(box.x) - 12);
      const area = {
        left,
        top: Math.max(0, Math.round(box.y) - 12),
        width: 420,
        height: Math.round(box.height) + 24,
      };
      area.width = Math.min(area.width, 1440 - left);
      const shown = sharp(pixels).extract(area);
      await shown
        .clone()
        .resize({ width: area.width * 3, kernel: 'nearest' })
        .toFile(`/tmp/walk-through/${picture(`glyph-${state}-${colorScheme}`)}.png`);
      await sharp(pixels)
        .png({ palette: true })
        .toFile(`/tmp/walk-through/${picture(`page-${state}-${colorScheme}`)}.png`);
      const { data, info } = await sharp(pixels)
        .extract({
          ...{ left: Math.round(box.x), top: Math.round(box.y) },
          ...{ width: Math.round(box.width), height: Math.round(box.height) },
        })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      let inked = 0;
      for (let at = 0; at < data.length; at += info.channels) {
        const far = [0, 1, 2].some((channel) => Math.abs(data[at + channel] - data[channel]) > 40);
        if (far) inked += 1;
      }
      note(`${state} (${colorScheme}): ${inked} of ${info.width * info.height} pixels, ${moving} movements`);
      assert.ok(inked >= 20, `${state} is hardly to be seen in the ${colorScheme} theme`);
      assert.ok(moving > 0, `${state} stands still`);
    }
  }

  /**
   * Whether the light goes over the words of a status, in both themes: strips of them through one round, and
   * how many pixels are different between two of them. `words` is what they say, for the report.
   */
  async function light(name, words, within = log(page)) {
    const text = within.locator('.status-text').filter({ hasText: words }).last();
    await text.waitFor({ timeout: START });
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(300);
      const frames = [];
      const running = await text.evaluate((element) =>
        element
          .getAnimations({ subtree: true })
          .filter((one) => one.playState === 'running')
          .map((one) => one.animationName),
      );
      for (let frame = 0; frame < 8; frame += 1) {
        const box = await text.boundingBox({ timeout: 2_000 });
        const clip = { x: Math.floor(box.x) - 2, y: Math.floor(box.y) - 2 };
        const size = { width: Math.ceil(box.width) + 4, height: Math.ceil(box.height) + 4 };
        frames.push(await page.screenshot({ animations: 'allow', clip: { ...clip, ...size } }));
        await page.waitForTimeout(120);
      }
      const says = await text.evaluate((element) => element.firstChild.textContent);
      const all = await Promise.all(
        frames.map((frame) => sharp(frame).removeAlpha().raw().toBuffer({ resolveWithObject: true })),
      );
      const { width, height, channels } = all[0].info;
      const same = all.filter(({ info }) => info.width === width && info.height === height);
      let most = 0;
      for (const { data } of same.slice(1)) {
        let changed = 0;
        for (let at = 0; at < data.length; at += channels)
          if ([0, 1, 2].some((one) => Math.abs(data[at + one] - same[0].data[at + one]) > 12)) changed += 1;
        most = Math.max(most, changed);
      }
      await sharp({ create: { width, height: height * same.length, channels: 3, background: '#888' } })
        .composite(
          same.map(({ data, info }, index) => ({ input: data, raw: info, left: 0, top: index * height })),
        )
        .png()
        .toFile(`/tmp/walk-through/${picture(`light-${name}-${colorScheme}`)}.png`);
      note(
        `light on “${says}” (${colorScheme}): ${same.length} frames, at most ${most} pixels change, ${running}`,
      );
      assert.deepEqual(running.toSorted(), ['status-text-window', 'status-text-words']);
      assert.ok(most >= 20, `the words “${says}” stand still in the ${colorScheme} theme`);
    }
  }

  /** Writes what the page shows into the report whenever it changes. */
  async function watch() {
    let before = '';
    let over = false;
    const since = Date.now();
    const loop = (async () => {
      while (!over) {
        const now = await page.evaluate(shownNow).catch(() => null);
        const text = JSON.stringify(now);
        if (now && text !== before) note(`${((Date.now() - since) / 1000).toFixed(1)} s ${text}`);
        if (now) before = text;
        await new Promise((resolve) => globalThis.setTimeout(resolve, 300));
      }
    })();
    return async () => {
      over = true;
      await loop;
    };
  }

  /** The title comes from the message, which starts with our own name for that reason. */
  /** Goes on with this session. It is ended at the last, whichever one comes after it. */
  function adopt(sessionId) {
    id = sessionId;
    undo.push([`session ${sessionId}`, () => end(sessionId)]);
    note(`session ${sessionId}`);
  }

  async function start(write) {
    await sidebar().getByRole('link', { name: 'New chat' }).click();
    await context.newChat();
    assert.equal(await button(page, 'More options').count(), 0);
    assert.equal(await page.getByRole('textbox', { name: 'Title' }).count(), 0);
    await input().focus();
    await write();
    const text = await input().inputValue();
    await look(page, picture('composer'));
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
    adopt(page.url().split('/').at(-1));
    return text;
  }

  async function glyphsOfTheStart() {
    await check(
      'a machine that starts and a message that waits have their pictures, in both themes',
      async () => {
        await glyph('starting');
        await light('starting', /machine/);
        await glyph('queued');
        await light('queued', /Waiting for the machine|Queued/);
        const mark = sidebar().locator('[aria-current=page]').locator('xpath=..');
        await mark
          .getByTitle(/Machine (requested|provisioning|starting|resuming) · a message is queued/)
          .waitFor({ timeout: 5_000 });
        await glyph('starting', mark);
      },
    );
    await check('the agent at work has its picture, in both themes', () => glyph('working'));
  }

  async function chat() {
    let text;
    let result;
    await check('a new chat has no “More options”, and takes code with the keys of the box', async () => {
      text = await start(async () => {
        await page.keyboard.type(
          `batch5 ${tag}: what does \`two\` hold? Answer with **the number** and \`two\` only.`,
        );
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type('```js');
        await page.keyboard.press('Enter');
        await page.keyboard.type('const one = 1;');
        await page.keyboard.press('Enter');
        await page.keyboard.type('const two = one + one;');
        await page.keyboard.press('Enter');
        await page.keyboard.type('```');
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type('Write the number in bold, and the name as inline code.');
        // Nothing of it was sent by Enter.
        assert.match(page.url(), /\/new/);
      });
      assert.match(text, /\n```js\nconst one = 1;\nconst two = one \+ one;\n```\nWrite/);
    });
    await glyphsOfTheStart();
    await check('the first turn is answered', async () => {
      result = await ended(await lastTurn(), 'chat');
      await button(page, 'Send').waitFor();
    });
    await check('the title is the first line of the message, and can be changed', async () => {
      const [line] = text.split('\n');
      assert.equal((await api('GET', `/sessions/${id}`)).title, line.slice(0, 80).trim());
      await page.getByRole('heading', { level: 1, name: line.slice(0, 80).trim(), exact: true }).waitFor();
      const title = `batch5 ${context.kind} ${tag}`;
      await button(page, 'Rename').click();
      await page.getByRole('textbox', { name: 'Title' }).fill(title);
      await page.keyboard.press('Enter');
      await page.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
      await sidebar().getByRole('link', { name: title, exact: true }).waitFor();
      assert.equal((await api('GET', `/sessions/${id}`)).title, title);
    });
    const bubble = log(page)
      .locator('[class*="group/message"]')
      .filter({ hasText: `batch5 ${tag}` });
    const answer = log(page).locator('[class*="group/message"]').filter({ hasText: 'The agent:' }).last();
    await check('the sent message shows its code as code', async () => {
      await bubble.locator('code').filter({ hasText: /^two$/ }).first().waitFor();
      await bubble
        .locator('strong')
        .filter({ hasText: /^the number$/ })
        .waitFor();
      await bubble.locator('pre').filter({ hasText: 'const two = one + one;' }).waitFor();
      await look(page, picture('message'));
    });
    await check('both messages are copied as they were written', async () => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url });
      const [sent, said] = [text, result.answers.join('\n\n')];
      for (const [message, expected] of [
        [bubble, sent],
        [answer, said],
      ]) {
        await message.hover();
        await message.getByRole('button', { name: 'Copy message' }).click();
        await message.getByText('Copied', { exact: true }).waitFor();
        const copied = await page.evaluate(() => globalThis.navigator.clipboard.readText());
        note(`copied: ${JSON.stringify(copied)}`);
        assert.equal(copied.trim(), expected.trim());
      }
      // Only then it says something that both are not the words on the screen.
      assert.match(said, /\*\*|`/);
    });
    await check('below the answer are the name of the model and the tokens of the turn', async () => {
      const { cost } = result;
      const facts = answer.getByRole('button', { name: /tokens/ });
      note(`facts: ${await facts.innerText()}; the api: ${JSON.stringify(cost)}`);
      assert.ok((await facts.innerText()).includes(harness.model));
      await facts.hover();
      const tip = page.locator('[data-radix-popper-content-wrapper]').getByLabel('Tokens of this turn');
      await tip.first().locator('dt').first().waitFor();
      const rows = await tip
        .first()
        .locator('div')
        .evaluateAll((all) =>
          Object.fromEntries(
            all.map((row) => [row.querySelector('dt').innerText, row.querySelector('dd').innerText]),
          ),
        );
      note(`breakdown: ${JSON.stringify(rows)}`);
      const cached = (name) => (cost.unreported?.includes(name) ? 'not reported' : count.format(cost[name]));
      const tokensIn = cost.inputTokens + cost.cacheReadTokens + cost.cacheWriteTokens;
      const { ['At list price, not paid']: price, ...tokens } = rows;
      assert.deepEqual(tokens, {
        'Input tokens': count.format(tokensIn),
        'read from the cache': cached('cacheReadTokens'),
        'written to the cache': cached('cacheWriteTokens'),
        'Output tokens': count.format(cost.outputTokens),
        Total: count.format(tokensIn + cost.outputTokens),
      });
      assert.equal(price !== undefined, cost.costMicros !== null);
      await look(page, picture('tokens'), '[data-radix-popper-content-wrapper]');
      await page.keyboard.press('Escape');
    });
  }

  async function limits() {
    await check('the gauge has no percentage, and opening it asks for the limits of now', async () => {
      const gauge = button(page, /^Usage limits/);
      assert.equal((await gauge.innerText()).trim(), '');
      assert.doesNotMatch(await gauge.getAttribute('aria-label'), /\d|%/);
      await gauge.click();
      const panel = page.getByRole('dialog', { name: /^Limits of this session/ });
      await panel.getByText(context.account, { exact: true }).waitFor();
      const status = panel.getByRole('status');
      await status
        .getByText(/^(Updated|Live numbers|As the harness)/)
        .first()
        .waitFor({ timeout: 30_000 });
      await look(page, picture('limits'), '[role=dialog]');
      note(`limits: ${JSON.stringify(await panel.innerText())}`);
      if (context.kind === 'codex') assert.match(await status.innerText(), /^Updated just now$/);
      else
        assert.match(
          await status.innerText(),
          /^Live numbers are unavailable: .+\n+As the harness reported it/,
        );
      await page.keyboard.press('Escape');
    });
  }

  async function openTerminal() {
    // It is ready as soon as the machine is.
    await button(page, 'Terminal').click();
    const terminal = page.getByRole('region', { name: 'Terminal' });
    const distance = terminal.getByRole('button', { name: /^Distance: \d+ ms$/ });
    await distance.waitFor({ timeout: 30_000 });
    const printed = await readTerminal(page);
    const enter = async (command) => {
      await page.keyboard.type(command, { delay: 40 });
      await page.keyboard.press('Enter');
    };
    const close = async () => {
      await page.keyboard.press('F6');
      await button(page, 'Close the terminal').click();
      await terminal.waitFor({ state: 'detached' });
    };
    return { terminal, printed, enter, close, distance };
  }

  async function terminal() {
    // Kept, so that a connection can be broken that does not notice that the network is gone.
    await page.addInitScript(() => {
      globalThis.sockets = [];
      globalThis.WebSocket = class extends globalThis.WebSocket {
        constructor(...given) {
          super(...given);
          globalThis.sockets.push(this);
        }
      };
    });
    await page.reload();
    await log(page).waitFor();
    let shell;
    await check('the terminal of the machine opens, and says how far away it is', async () => {
      shell = await openTerminal();
      await shell.enter('echo near-$((40 + 2))');
      await shell.printed.getByText('near-42').waitFor();
      // The second measurement knows the way to the machine too.
      await page.waitForTimeout(9_000);
      await shell.distance.click();
      const details = page.getByRole('dialog', { name: 'Where the time goes' });
      const parts = (await details.locator('dl').innerText()).replaceAll('\n', ' ');
      note(`${await shell.distance.getAttribute('aria-label')}; ${parts}`);
      await page.keyboard.press('Escape');
      await details.waitFor({ state: 'detached' });
    });
    if (!shell) return;
    const { terminal, printed, enter, close } = shell;
    const predicted = terminal.locator('[data-predictions]');
    /** Whatever the check before has left on the line. */
    const freshLine = async () => {
      await terminal.locator('.xterm-helper-textarea').focus();
      await page.keyboard.press('Control+c');
      await page.waitForTimeout(600);
      await enter('clear');
      await page.waitForTimeout(800);
    };

    await check('keys are on the screen before the machine has echoed them', async () => {
      await terminal.locator('.xterm-helper-textarea').focus();
      await page.evaluate(() => {
        const { document, performance, MutationObserver, requestAnimationFrame } = globalThis;
        const layer = document.querySelector('[data-predictions]');
        const waiting = [];
        let alone = null;
        globalThis.times = { drawn: [], echoed: [] };
        document.addEventListener(
          'keydown',
          () => {
            waiting.push(performance.now());
            if (layer.textContent === '') alone = performance.now();
          },
          true,
        );
        new MutationObserver(() => {
          const pressed = waiting.splice(0);
          // An empty layer: what the machine sent has taken the place of the prediction.
          if (layer.textContent === '' && alone !== null) {
            globalThis.times.echoed.push(performance.now() - alone);
            alone = null;
          }
          requestAnimationFrame(() => {
            for (const at of pressed) globalThis.times.drawn.push(performance.now() - at);
          });
        }).observe(layer, { childList: true });
      });
      const command = 'echo smooth-$((6 * 7))';
      await page.keyboard.type(command.slice(0, 4));
      const early = await predicted.textContent();
      note(`right after four keys the page predicts ${JSON.stringify(early)}`);
      assert.match(early, /^echo/);
      // Slowly enough that each key is echoed before the next.
      await page.keyboard.type(command.slice(4), { delay: 700 });
      await look(page, picture('terminal'));
      const { drawn, echoed } = await page.evaluate(() => globalThis.times);
      const of = (all) => {
        const sorted = all.toSorted((one, other) => one - other);
        return { median: sorted[Math.floor(sorted.length / 2)], most: sorted.at(-1), count: sorted.length };
      };
      const [seen, heard] = [of(drawn), of(echoed)];
      note(`drawn after ${JSON.stringify(seen)} ms, echoed after ${JSON.stringify(heard)} ms`);
      await page.keyboard.press('Enter');
      await printed.getByText('smooth-42', { exact: true }).waitFor();
      await printed.getByText(command).waitFor();
      await page.waitForTimeout(1_000);
      assert.equal(await predicted.textContent(), '');
      assert.ok(heard.count >= 10 && seen.median < 34 && seen.median < heard.median / 2);
    });
    await check('a password shows nothing', async () => {
      await freshLine();
      await enter('read -rs -p "Password: " word; echo " got-${#word}"');
      await printed.getByText('Password:', { exact: true }).waitFor();
      for (const key of 'hunter2') {
        await page.keyboard.type(key);
        assert.equal(await predicted.textContent(), '');
        await page.waitForTimeout(150);
      }
      await page.waitForTimeout(1_000);
      assert.doesNotMatch(await printed.innerText(), /h.?u.?n/);
      await page.keyboard.press('Enter');
      await printed.getByText('got-7').waitFor();
      assert.doesNotMatch(await printed.innerText(), /hunter2/);
    });
    await check('a flood of output ends, and Ctrl+C stops an endless one soon', async () => {
      await freshLine();
      const since = Date.now();
      await enter('yes | head -200000; echo flood-$((1 + 1))');
      await printed.getByText('flood-2', { exact: true }).waitFor({ timeout: 30_000 });
      note(`200000 lines took ${Date.now() - since} ms, with typing`);
      await enter('yes');
      await page.waitForTimeout(3_000);
      const stopped = Date.now();
      await page.keyboard.press('Control+c');
      await page.keyboard.type('echo after-$((2 + 1))\n');
      await printed.getByText('after-3', { exact: true }).waitFor({ timeout: 10_000 });
      const took = Date.now() - stopped;
      note(`Ctrl+C and the next command took ${took} ms`);
      assert.ok(took < 4_000, `${took} ms`);
    });
    await check('the search finds what was printed', async () => {
      await button(terminal, 'Search in the terminal').click();
      const search = terminal.getByRole('search', { name: 'Terminal' });
      await search.getByRole('textbox').fill('after-3');
      await search
        .getByRole('status')
        .getByText(/^\d+ of \d+$/)
        .waitFor();
      note(`search: ${await search.getByRole('status').innerText()}`);
      await look(page, picture('terminal-search'));
      await search.getByRole('textbox').fill('not-there');
      await search.getByRole('status').getByText('Not found').waitFor();
      await button(terminal, 'End the search').click();
    });
    await check('without a network it says so, and comes back with everything once', async () => {
      await freshLine();
      await enter(
        'clear; kept=42; for a in 1 2 3 4 5; do for b in 1 2 3 4 5 6 7 8 9; do printf "$a-$b "; sleep 0.5; done; echo; done',
      );
      await printed.getByText(/^1-1 1-2 1-3/).waitFor();
      const known = problems.length;
      await page.context().setOffline(true);
      const reconnecting = terminal.getByText('Reconnecting…');
      const since = Date.now();
      try {
        const noticed = await reconnecting.waitFor({ timeout: 15_000 }).then(
          () => true,
          () => false,
        );
        if (!noticed) {
          note('the emulation left the open socket alone, so it is closed too');
          await page.evaluate(() => globalThis.sockets.forEach((socket) => socket.close(4001)));
          await reconnecting.waitFor();
        }
        note(`“Reconnecting…” after ${Date.now() - since} ms`);
        await look(page, picture('terminal-away'));
        await page.waitForTimeout(3_000);
      } finally {
        await page.context().setOffline(false);
      }
      const online = Date.now();
      await terminal.getByText('Connected', { exact: true }).waitFor({ timeout: 30_000 });
      note(`connected ${Date.now() - online} ms after the network was back`);
      // The browser reports every request that found no network. That is the only thing it may say.
      const reported = problems.splice(known);
      problems.push(...reported.filter((one) => !/ERR_INTERNET_DISCONNECTED/.test(one)));
      await printed
        .getByText(/5-1 .*5-9/)
        .first()
        .waitFor({ timeout: 40_000 })
        .catch(async (error) => {
          note(`the screen as text: ${JSON.stringify(await printed.innerText())}`);
          throw error;
        });
      const text = await printed.innerText();
      for (let line = 1; line <= 5; line += 1) {
        const whole = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((at) => `${line}-${at}`).join(' ');
        assert.equal(text.split(whole).length, 2, `${whole} is not there once: ${text}`);
      }
      await enter('echo "still-$kept"');
      await printed.getByText('still-42', { exact: true }).waitFor();
      await look(page, picture('terminal-back'));
      await close();
    });
  }

  const isCodex = context.kind === 'codex';
  // A model that puts `&` behind a command hides it from Codex, and from everyone.
  const OPEN =
    'with your command tool and a yield time of one second, so that it returns while the command runs. No `&`, no nohup';
  const TOGETHER = isCodex
    ? 'Call your tool for spawning agents twice, in parallel: one agent runs `sleep 20; echo alpha`, the other ' +
      '`sleep 35; echo beta`, and each reports the word. Then run `sleep 40 && echo done` yourself, ' +
      `${OPEN}. Do not wait for any of them: reply "started" at once.`
    : 'All in one step: start two subagents in parallel, one runs `sleep 20; echo alpha`, the other ' +
      '`sleep 35; echo beta`, and each reports the word; and run `sleep 40 && echo done` as a background ' +
      'command of your own. Do not wait for any of them: reply "started" at once.';
  const SERVERS = isCodex
    ? `Run \`sleep 600\` and \`sleep 601\` as two separate commands, each ${OPEN}. ` +
      'Do not wait for them and do not stop them: reply "both run" at once.'
    : 'Run two background commands: `sleep 600` and `sleep 601`. Do not wait for them and do not stop them: ' +
      'reply "both run" at once.';

  async function activity() {
    let unwatch;
    let turnId;
    await check('two subagents and a command at once: cards, the indicator and its list', async () => {
      if (id === undefined) await start(() => page.keyboard.insertText(`batch5 ${tag}: ${TOGETHER}`));
      else await send(page, TOGETHER);
      unwatch = await watch();
      turnId = await eventually('the turn', START, lastTurn);
      const indicator = page.getByRole('button', { name: /^\d+ (subagent|background)/ });
      await indicator.waitFor({ timeout: 2 * START });
      await eventually('three things that run', 60_000, async () => {
        const all = await activities(turnId);
        return all.filter(({ status }) => status === 'running').length >= 3;
      }).catch((error) => note(error.message));
      await glyph('tool').catch((error) => note(`the wrench: ${error.message}`));
      await light('running', /Running/).catch((error) => note(`the light: ${error.message}`));
      await look(page, picture('activity-running'));
      await indicator.click();
      const panel = page.getByRole('dialog', { name: 'Activity in this session' });
      await panel.getByRole('list', { name: 'Running' }).waitFor();
      note(`panel: ${JSON.stringify(await panel.innerText())}`);
      await look(page, picture('activity-panel'));
      await page.keyboard.press('Escape');
      for (const one of await activities(turnId)) note(`now: ${tell(one)}`);
      const all = await activities(turnId);
      assert.equal(all.filter(({ kind }) => kind === 'subagent').length, 2);
      assert.equal(all.filter(({ kind }) => kind === 'background_command').length, 1);
      await log(page).getByRole('region', { name: '2 subagents' }).waitFor();
    });
    await check('a reload brings back what runs', async () => {
      const before = await page.evaluate(shownNow);
      await unwatch?.();
      await page.reload();
      await log(page).locator('[id^=card-]').first().waitFor();
      const after = await page.evaluate(shownNow);
      note(`before: ${JSON.stringify(before)}`);
      note(`after:  ${JSON.stringify(after)}`);
      unwatch = await watch();
      assert.deepEqual(
        [after.cards.length, after.groups.length],
        [before.cards.length, before.groups.length],
      );
      assert.ok(after.cards.some((card) => /Running/.test(card)));
    });
    await check('each ends as it really did', async () => {
      const { answers } = await ended(turnId, 'together');
      const all = await activities(turnId);
      for (const one of all) note(`end: ${tell(one)}`);
      for (const { status, ending } of all) assert.deepEqual([status, ending], ['completed', 'finished']);
      const results = JSON.stringify([answers, all.map(({ result }) => result)]);
      for (const word of ['alpha', 'beta']) assert.match(results, new RegExp(word));
      await button(page, 'Stop').waitFor({ state: 'detached' });
      const cards = log(page).locator('[id^=card-]');
      for (let index = 0; index < (await cards.count()); index += 1) {
        await cards.nth(index).getByRole('button').first().click();
      }
      await look(page, picture('activity-ended'));
    });
    await unwatch?.();

    unwatch = await watch();
    await check('one of two commands is stopped, and only the other is listed', async () => {
      await send(page, SERVERS);
      const before = turnId;
      turnId = await eventually('the next turn', START, async () => {
        const now = await lastTurn();
        return now !== before && now;
      });
      await log(page).getByText('Answered. Still running: 2 background tasks').waitFor({ timeout: 120_000 });
      const [first] = (await activities(turnId)).filter(({ detail, title }) =>
        /600/.test(`${detail} ${title}`),
      );
      await page.getByRole('button', { name: '2 background tasks', exact: true }).click();
      const panel = page.getByRole('dialog', { name: 'Activity in this session' });
      await panel.getByRole('button', { name: `Stop ${first.title}`, exact: true }).click();
      await panel.getByText(first.title).waitFor({ state: 'detached', timeout: 30_000 });
      await look(page, picture('activity-stopped'));
      await page.keyboard.press('Escape');
      await log(page).getByText('Answered. Still running: 1 background task').waitFor({ timeout: 60_000 });
      for (const one of await activities(turnId)) note(`after the stop: ${tell(one)}`);
      await input().fill('Reply "ok" only.');
      await button(page, 'Send').waitFor();
      await button(page, 'Stop').waitFor({ state: 'detached' });
      assert.ok(await button(page, 'Send').isEnabled());
      await look(page, picture('send-beside-work'));
    });
    await check('the next message is answered while the other command goes on', async () => {
      if ((await input().inputValue()) === '') await input().fill('Reply "ok" only.');
      await button(page, 'Send').click();
      await eventually('the answer', 120_000, async () =>
        (await messages()).some(({ role, body }) => role === 'assistant' && /^"?ok"?\.?$/i.test(body.trim())),
      );
      const all = await activities(turnId);
      for (const one of all) note(`now: ${tell(one)}`);
      assert.deepEqual(all.map(({ status }) => status).toSorted(), ['cancelled', 'running']);
      await look(page, picture('activity-next-message'));
      const { printed, enter, close } = await openTerminal();
      await enter('echo left-$(pgrep -fc "[s]leep 60")');
      const line = printed.getByText(/^left-\d+$/);
      await line.waitFor();
      note(`on the machine: ${await line.innerText()}`);
      assert.notEqual(await line.innerText(), 'left-0');
      const other = all.find(({ status }) => status === 'running');
      await api(
        'POST',
        `/sessions/${context.session()}/turns/${turnId}/activities/${encodeURIComponent(other.id)}/stop`,
      );
      await ended(turnId, 'commands');
      await close();
    });
    await unwatch();
  }

  /** A session of its own, whose machine lives no longer than it may be idle: its work is at risk at once. */
  async function risk() {
    const { items: accounts } = await api('GET', '/harness-accounts');
    const { items: projects } = await api('GET', '/projects');
    const title = `batch5 risk ${tag}`;
    const session = await api('POST', '/sessions', {
      ...{ title, projectId: projects.find(({ slug }) => slug === 'default').id, harness: context.kind },
      ...{ providerProfileId: profile.id, model: harness.id, reasoningEffort: 'low' },
      harnessAccountId: accounts.find(({ label }) => label === context.account).id,
      ...{ maxLifetimeSeconds: 900, idleTimeoutSeconds: 900, firstMessage: 'Reply "ok" only.' },
    });
    adopt(session.id);
    await check('a machine with a short life is ready', () => lastTurn().then((turn) => ended(turn, 'risk')));
    await check('work at risk is a symbol in the list, which says more when it is asked', async () => {
      await sidebar().getByRole('link', { name: 'All sessions' }).click();
      const list = page.getByRole('main').getByRole('list', { name: 'Sessions' });
      const row = list.getByRole('listitem').filter({ hasText: title });
      const symbol = row.getByRole('button', { name: 'Work at risk' });
      await symbol.waitFor();
      assert.doesNotMatch(await row.innerText(), /at risk/i);
      for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ colorScheme });
        await symbol.hover();
        const tip = page.getByRole('tooltip').first();
        await tip.getByText(/^This machine will be destroyed at/).waitFor();
        if (colorScheme === 'light') note(`tooltip: ${JSON.stringify(await tip.innerText())}`);
        await look(page, picture(`risk-${colorScheme}`), '[data-radix-popper-content-wrapper]');
        await page.mouse.move(5, 5, { steps: 5 });
      }
      await row.getByRole('link').first().click();
      await log(page).waitFor();
    });
    if (!profile.capabilities.harnesses.includes('antigravity')) return;
    await check('the program of Antigravity is on the machine, in the version of the profile', async () => {
      const { printed, enter, close } = await openTerminal();
      // By its place: the shell of a terminal is a login shell, and those of some images set their own PATH.
      await enter('clear; echo "path $PATH"; echo "found: $(command -v node claude agy | xargs)"');
      await enter(
        'ls /opt/yoke/harness/bin | xargs; echo "agy=$(/opt/yoke/harness/bin/agy --version 2>&1 | head -1)"',
      );
      const line = printed.getByText(/^agy=./);
      await line.waitFor({ timeout: 30_000 });
      note((await printed.innerText()).trim());
      await look(page, picture('agy'));
      assert.match(await line.innerText(), /^agy=.*\b1\.6\.6\b/);
      await close();
    });
  }

  /** As far as Google's address. Nobody signs in, and no code is given. */
  async function signIn() {
    await check('“Sign in with Antigravity” shows Google’s address, and can be cancelled', async () => {
      // The page of the accounts asks for their limits, which counts as a use of them.
      const accounts = async () =>
        (await api('GET', '/harness-accounts')).items.map(({ id, credential }) => [id, credential.version]);
      const before = await accounts();
      await page.goto(`${url}/o/${context.org}/settings/harness-accounts`);
      await page.getByRole('link', { name: 'Add account' }).first().click();
      const dialog = page.getByRole('dialog', { name: 'Add a harness account' });
      await dialog.getByRole('combobox', { name: 'Harness' }).click();
      await page.getByRole('option', { name: 'Antigravity', exact: true }).click();
      await dialog.getByRole('textbox', { name: 'Label' }).fill(`batch5 ${tag}`);
      await look(page, picture('sign-in-start'), '[role=dialog]');
      await dialog.getByRole('button', { name: 'Sign in with Antigravity' }).click();
      const link = dialog.getByRole('link', { name: /^Open Google’s sign-in/ });
      await link.waitFor({ timeout: 60_000 });
      const { origin, pathname, searchParams } = new globalThis.URL(await link.getAttribute('href'));
      note(`the address: ${origin}${pathname} with ${[...searchParams.keys()].join(', ')}`);
      assert.equal(origin, 'https://accounts.google.com');
      await dialog.getByRole('textbox', { name: /^Code/ }).waitFor();
      await look(page, picture('sign-in-code'), '[role=dialog]');
      const cancelled = page.waitForResponse(
        (response) => response.request().method() === 'DELETE' && /sign-ins/.test(response.url()),
      );
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      const response = await cancelled;
      note(`cancelled: ${response.status()}`);
      assert.ok(response.ok());
      assert.deepEqual(await accounts(), before);
    });
  }

  /** The colours of an open terminal, which are only pixels, against those of the page. */
  async function theme() {
    await check('an open terminal changes its colours with the theme', async () => {
      const { terminal, close } = await openTerminal();
      const screen = terminal.locator('.xterm-screen').first();
      for (const colorScheme of ['light', 'dark', 'light']) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(800);
        const { dominant } = await sharp(await screen.screenshot()).stats();
        const background = await page.evaluate(() => {
          const { document, getComputedStyle } = globalThis;
          return getComputedStyle(document.body).backgroundColor;
        });
        const brightness = (dominant.r + dominant.g + dominant.b) / 3;
        note(`${colorScheme}: the terminal ${JSON.stringify(dominant)}, the page ${background}`);
        assert.ok(
          colorScheme === 'light' ? brightness > 180 : brightness < 80,
          `${colorScheme}: ${brightness}`,
        );
        await look(page, picture(`terminal-theme-${colorScheme}`));
      }
      await close();
    });
  }

  /** One turn with a command that takes long enough to look at the words while it runs. */
  async function lights() {
    await check('the light goes over “Queued” and “Working”, in both themes', async () => {
      if (id === undefined) {
        await start(() => page.keyboard.insertText(`batch5 ${tag}: reply "ok" only.`));
        await ended(await lastTurn(), 'first');
      }
      const known = problems.length;
      await send(page, 'Use your command tool to run exactly: sleep 75; echo slept. Wait for it.');
      // The state passes in half a second, so the page is kept from hearing what comes next.
      const queued = log(page)
        .locator('.status-text')
        .filter({ hasText: /^Queued/ });
      await queued.waitFor();
      await page.context().setOffline(true);
      try {
        await light('queued-on-machine', /^Queued/);
      } finally {
        await page.context().setOffline(false);
      }
      await light('working', /^Working/);
      const reported = problems.splice(known);
      problems.push(...reported.filter((one) => !/ERR_INTERNET_DISCONNECTED/.test(one)));
      await button(page, 'Stop').click();
      await button(page, 'Stop').waitFor({ state: 'detached', timeout: 30_000 });
    });
  }

  /** What people type in a terminal is found without its path, and no login is in its environment. */
  async function programs() {
    await check('the terminal finds Node and the programs of the harnesses by their names', async () => {
      const { printed, enter, close } = await openTerminal();
      const names = ['node', ...profile.capabilities.harnesses.map((kind) => PROGRAMS[kind])].filter(Boolean);
      await enter(
        `clear; for name in ${names.join(' ')}; do echo "at $(command -v $name || echo nowhere)"; done; echo end`,
      );
      await printed.getByText('end', { exact: true }).waitFor();
      const found = (await printed.innerText()).match(/^at \S+$/gm);
      note(`${names.join(' ')}: ${found.join(', ')}`);
      await look(page, picture('programs'));
      await enter('clear; echo names $(env | cut -d= -f1 | sort | xargs)');
      await printed.getByText(/^names [A-Z]/).waitFor();
      const environment = (await printed.innerText()).replace(/\s+/g, ' ');
      note(environment);
      assert.doesNotMatch(environment, /YOKE_|TOKEN|SECRET|AUTH|API_KEY/);
      await close();
      assert.equal(found.length, names.length);
      for (const one of found) assert.match(one, /^at \/opt\/yoke\//);
    });
  }

  const tools = {
    start,
    note,
    events,
    messages,
    lastTurn,
    activities,
    tell,
    openTerminal,
    ended,
    session: () => id,
    adopt,
  };
  const agy = antigravity(context, tools);
  const ways = remote(context, tools);
  const connected = connections(context, tools);
  const workspace = workspaceSteps(context, tools);
  const previews = previewSteps(context, tools);
  const screen = desktop(context, tools);
  const repository = repositories(context, tools);
  const provider = profiles(context, tools);
  const pages = sweep(context, tools, { openDesktop: screen.openPanel, ...repository });
  const known = {
    'profile-make': provider.make,
    'profile-latest': provider.latest,
    'profile-delete': provider.remove,
    'profile-drop': provider.drop,
    sweep: pages.everything,
    'gh-read': pages.ghRead,
    'repo-connect': repository.connect,
    'repo-cwd': repository.cwd,
    'repo-multi': repository.several,
    'repo-scope': repository.scope,
    'repo-picker': repository.picker,
    'repo-add-later': repository.addLater,
    ...skillsAndConnectors(context, tools),
    ...pluginSteps(context, tools),
    ...background(context, tools),
    ...promises(context, tools),
    ...{ chat, terminal, limits, activity, risk, theme, lights, programs, 'sign-in': signIn },
    'terminal-tabs': ways.terminalTabs,
    'ports-auto': ways.portsAuto,
    'ports-private': ways.portsPrivate,
    'ssh-endpoint': ways.sshEndpoint,
    'desktop-open': screen.open,
    'desktop-cutoff': screen.cutoff,
    'desktop-browser': screen.browser,
    'desktop-compact': screen.compact,
    'desktop-wake': screen.wake,
    'desktop-memory': screen.memory,
    'desktop-form': screen.form,
    'desktop-kept': screen.kept,
    'antigravity-models': agy.models,
    'antigravity-images': agy.images,
    'antigravity-approval': agy.approval,
    'antigravity-connector': agy.connector,
    'antigravity-limits': agy.limits,
    'antigravity-subagent': agy.subagent,
    'antigravity-stop': agy.stop,
    'conn-aws-role': connected.awsRole,
    'conn-vault': connected.vault,
    'conn-vpn': connected.vpn,
    'conn-leak': connected.leak,
    'files-view': workspace.files,
    'history-view': workspace.history,
    'outputs-asked': workspace.saved,
    'outputs-view': workspace.outputs,
    'previews-view': previews.view,
    'claude-tools': previews.offered,
  };
  for (const name of names) {
    assert.ok(known[name], `there is no step ${name}`);
    done(`--- ${name}`);
    await known[name]();
  }
}
