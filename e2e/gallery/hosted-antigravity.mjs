// Steps of `HOSTED_CHECK=experience` for Antigravity with a real login: which model answers, what a login
// that lacks a model says, and each thing that this harness can do. Started by hosted-work.mjs. The steps go on
// in one session, because each new machine takes a while.
import assert from 'node:assert/strict';
import { button, chooseMode, details, log, look, send } from './real-browser.mjs';

const START = 90_000;
const count = new Intl.NumberFormat('en');
/** A step of the CLI's own records, by its model. Nothing else of them is read. */
const RECORDED =
  `cat $(find ~ -path '*/.system_generated/logs/transcript.jsonl') | ` +
  `grep -o '"model":"[^"]*"' | cut -d'"' -f4 | uniq -c | xargs echo recorded:`;

export function antigravity(context, tools) {
  const { page, api, check, eventually, picture, tag } = context;
  const { start, note, events, messages, lastTurn, activities, tell, openTerminal, session } = tools;
  const answers = () => log(page).locator('[class*="group/message"]').filter({ hasText: 'The agent:' });
  const model = () => button(page, /^Model:/);

  /** What the product knows about a turn that is over, whichever way it ended. */
  async function ended(turnId, what, expected = 'completed') {
    const view = await eventually(`the end of the turn (${what})`, 420_000, async () => {
      const turn = await api('GET', `/sessions/${session()}/turns/${turnId}`);
      return /^(completed|failed|interrupted)$/.test(turn.status) && turn;
    });
    const all = (await events()).filter((event) => event.turnId === turnId);
    const said = (await messages())
      .filter((message) => message.turnId === turnId && message.role === 'assistant')
      .map(({ body }) => body);
    const known = all.filter(({ type }) => /^(tool\.|turn\.|error|agent)/.test(type));
    const cost = all.findLast(({ cost }) => cost)?.cost;
    note(
      `turn ${what}: ${view.status}, asked ${view.model}/${view.reasoningEffort}, reported ${view.reportedModel}`,
    );
    note(`  answers: ${JSON.stringify(said.map((one) => one.slice(0, 300)))}`);
    note(`  tokens: ${JSON.stringify(cost)}`);
    for (const event of known) note(`  ${JSON.stringify({ ...event, cost: undefined }).slice(0, 500)}`);
    assert.equal(view.status, expected);
    return { ...view, said, all, cost };
  }
  async function next(text, what, expected) {
    const before = await lastTurn();
    await send(page, text);
    const turnId = await eventually('the next turn', START, async () => {
      const now = await lastTurn();
      return now !== before && now;
    });
    return ended(turnId, what, expected);
  }

  async function choose(name, effort) {
    await model().click();
    const wanted = page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) });
    if ((await wanted.count()) === 0) await page.getByRole('menuitem', { name: 'More models' }).click();
    await wanted.first().click();
    if (effort) {
      await model().click();
      await page.getByRole('menuitem', { name: /^Effort/ }).click();
      await page
        .getByRole('menu', { name: 'Effort' })
        .getByRole('menuitemradio', { name: new RegExp(`^${effort}`) })
        .click();
    }
    note(`chosen: ${await model().innerText()}`);
  }

  /** The line under the newest answer, with the numbers of the api. */
  async function under({ cost, reportedModel }, label, effort) {
    const facts = answers()
      .last()
      .getByRole('button', { name: /tokens/ });
    await facts.waitFor();
    const text = await facts.innerText();
    note(`under the answer: ${text}`);
    assert.ok(text.startsWith(`${label} · ${effort} effort · `), text);
    assert.ok(reportedModel, 'the api names no model');
    assert.ok(cost.inputTokens + cost.cacheReadTokens > 0 && cost.outputTokens > 0);
  }

  /** Which model answers, and who says so. */
  async function models() {
    let known = [];
    await check('the menu of a new chat lists the models of Antigravity', async () => {
      const { items } = await api('GET', '/harness-models');
      known = items.find(({ harness }) => harness === 'antigravity').models.map(({ label }) => label);
      note(`the api: ${known.join(', ')}`);
      assert.ok(known.includes('Gemini Helium') && known.includes('Gemini Hydrogen'));
      await context.newChat();
      await button(page, /^Agent:/).click();
      const shown = page.getByRole('menuitemradio');
      await shown.filter({ hasText: 'Gemini Hydrogen' }).waitFor();
      await look(page, picture('models'), '[role=menu]');
      const listed = await shown.allInnerTexts();
      await page.getByRole('menuitem', { name: 'More models' }).click();
      await page.getByRole('group', { name: 'More models' }).waitFor();
      await look(page, picture('more-models'), '[role=menu]');
      const all = [...listed, ...(await shown.allInnerTexts())].join('\n');
      for (const label of known) assert.ok(all.includes(label), `${label} is not in the menu`);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
    });

    let turn;
    await check('Gemini Hydrogen with little effort answers, and is named with its tokens', async () => {
      await start(() =>
        page.keyboard.insertText(`agyparity ${tag}: remember the word heron-${tag}. Reply "ok" only.`),
      );
      turn = await ended(await lastTurn(), 'Hydrogen');
      assert.deepEqual([turn.model, turn.reasoningEffort], ['gemini-4-hydrogen', 'low']);
      assert.equal(turn.reportedModel, 'gemini-4-hydrogen-low');
      const started = turn.all.find(({ type }) => type === 'turn.started');
      assert.deepEqual([started.model, started.reasoningEffort], ['gemini-4-hydrogen', 'low']);
      await under(turn, 'Gemini Hydrogen', 'Low');
      await look(page, picture('hydrogen'));
    });
    await check('the same chat goes on with Gemini Helium, which knows what was said before', async () => {
      await choose('Gemini Helium', 'Medium');
      turn = await next('Which word did I ask you to remember? Reply with it only.', 'Helium');
      assert.equal(turn.reportedModel, 'gemini-helium-medium');
      assert.match(turn.said.join(), new RegExp(`heron-${tag}`));
      await under(turn, 'Gemini Helium', 'Medium');
      await look(page, picture('helium'));
    });
    /** The details beside the chat, and the api, for each model. */
    const byModel = async (labels) => {
      const { models, total } = await api('GET', `/sessions/${session()}/usage`);
      note(
        `usage: ${JSON.stringify(models.map(({ label, turns, inputTokens, cacheReadTokens, outputTokens }) => ({ label, turns, inputTokens, cacheReadTokens, outputTokens })))}`,
      );
      if (!(await details(page).isVisible())) await button(page, 'Session details').click();
      const usage = details(page).getByRole('region', { name: 'Usage' });
      await usage.getByText(count.format(total.outputTokens), { exact: true }).first().waitFor();
      for (const label of labels) await usage.getByRole('heading', { name: label, exact: true }).waitFor();
      note(`details: ${JSON.stringify(await usage.innerText())}`);
      const sum = (key) => models.reduce((all, one) => all + one[key], 0);
      assert.deepEqual([sum('inputTokens'), sum('outputTokens')], [total.inputTokens, total.outputTokens]);
    };
    await check('the details list what each of the two models used', async () => {
      await byModel(['Gemini Hydrogen, low', 'Gemini Helium, medium']);
      await look(page, picture('usage-by-model'));
    });
    await check('a model that the plan lacks ends the turn with the models that it has', async () => {
      await choose('Gemini Neon');
      turn = await next('Reply "ok" only.', 'Neon', 'failed');
      const said = log(page)
        .getByText(/has no model “gemini-4-neon/)
        .first();
      await said.waitFor();
      note(`the page: ${await said.innerText()}`);
      assert.match(
        await said.innerText(),
        /It has: .*Gemini Helium.*Gemini Hydrogen|It has: .*Gemini Hydrogen.*Gemini Helium/,
      );
      await look(page, picture('neon'));
    });
    await check('without a choice the page names the model that the CLI really used', async () => {
      await choose('Default');
      turn = await next('Reply "ok" only.', 'default');
      assert.deepEqual([turn.model, turn.reasoningEffort], [null, null]);
      const { printed, enter, close } = await openTerminal();
      await enter('clear');
      await enter(RECORDED);
      const line = printed.getByText(/^recorded: \d/);
      await line.waitFor();
      // Long lines wrap on the screen.
      const text = (await printed.innerText()).replace(/\s+/g, ' ');
      const recorded = text.slice(text.lastIndexOf('recorded: ')).match(/(?<=\d )(?:gemini|claude)-[\w.-]+/g);
      note(`the CLI's own records: ${recorded.join(', ')}; the product: ${turn.reportedModel}`);
      assert.equal(recorded.at(-1), turn.reportedModel);
      await close();
      const facts = await answers()
        .last()
        .getByRole('button', { name: /tokens/ })
        .innerText();
      note(`under the answer: ${facts}`);
      assert.match(facts, /^Gemini \w+ · \w+( high)? effort · /);
      await look(page, picture('default'));
    });
    await check('usage of the organization lists the models', async () => {
      const { tokens } = await api('GET', '/usage?groupBy=model');
      note(`usage by model: ${tokens.rows.map(({ key, turns }) => `${key} (${turns})`).join(', ')}`);
      const url = page.url();
      await page.goto(`${new globalThis.URL(url).origin}/o/${context.org}/settings/usage?view=cost`);
      const main = page.getByRole('main');
      await main
        .getByText(/Gemini Hydrogen|gemini-4-hydrogen/)
        .first()
        .waitFor();
      await main
        .getByText(/Gemini Helium|gemini-helium/)
        .first()
        .waitFor();
      await look(page, picture('usage-page'));
      note(`the page of usage: ${JSON.stringify((await main.innerText()).slice(0, 2500))}`);
      await page.goto(url);
      await log(page).waitFor();
    });
  }

  /** The session of the other steps, or one of its own. */
  async function ready() {
    if (session() !== undefined) return;
    await start(() => page.keyboard.insertText(`agyparity ${tag}: reply "ok" only.`));
    await ended(await lastTurn(), 'first');
  }
  /** Sends a message and gives its turn at once. */
  async function begin(text) {
    const before = await lastTurn();
    await send(page, text);
    return eventually('the next turn', START, async () => {
      const now = await lastTurn();
      return now !== before && now;
    });
  }
  const question = () => log(page).getByRole('group', { name: /^Allow .*\?/ });
  /** Answers each question of a turn until it is over, and gives what was asked. */
  async function answering(turnId, answer, what, expected) {
    const asked = [];
    let over = false;
    const loop = (async () => {
      while (!over) {
        const card = question().first();
        if (await card.isVisible().catch(() => false)) {
          const text = await card.innerText().catch(() => '');
          asked.push(text);
          note(`asked: ${JSON.stringify(text.slice(0, 400))}`);
          if (asked.length === 1) await look(page, picture(`${what}-asked`));
          await button(card, answer)
            .click({ timeout: 5_000 })
            .catch((error) => note(error.message));
          await page.waitForTimeout(1_000);
        }
        await page.waitForTimeout(300);
      }
    })();
    try {
      return { ...(await ended(turnId, what, expected)), asked };
    } finally {
      over = true;
      await loop;
    }
  }
  /** How many processes on the machine have this in their command. */
  async function left(pattern) {
    const { printed, enter, close } = await openTerminal();
    await enter(`clear; echo left-$(pgrep -fc "${pattern}")`);
    const line = printed.getByText(/^left-\d+$/);
    await line.waitFor();
    const text = await line.innerText();
    note(`commands on the machine: ${text}`);
    await close();
    return text;
  }

  async function images() {
    await ready();
    await check('the model sees a picture of the message', async () => {
      const drawn = await context.drawing('png');
      await page.getByLabel('Images to attach').setInputFiles(drawn.file);
      await context.uploaded(drawn.file.name);
      const turn = await next(
        'Which word with a number, which colour and which shape are in the picture? Answer on one line only.',
        'image',
      );
      note(`on the picture: ${drawn.says}`);
      assert.ok(drawn.isIn(turn.said.join('\n')), 'the answer does not say what is on it');
      await look(page, picture('image'));
    });
  }

  async function approval() {
    const word = `robin-${tag}`;
    await ready();
    await check('in Ask mode a command waits for a person, and runs once it is allowed', async () => {
      await chooseMode(page, 'Ask');
      const turnId = await begin(
        `Remember the word ${word}. Use your command tool once to run exactly: echo ran-$((40 + 2))-${tag}. Then reply with its output only.`,
      );
      const turn = await answering(turnId, 'Allow', 'allow');
      assert.ok(turn.asked.length > 0, 'nobody was asked');
      assert.match(turn.said.join(), new RegExp(`ran-42-${tag}`));
      await look(page, picture('allowed'));
    });
    await check('after a refusal the agent goes on and answers', async () => {
      const turnId = await begin(
        `Use your command tool once to run exactly: echo no-${tag}. If that is declined, do not try again and reply with the word that I asked you to remember.`,
      );
      const turn = await answering(turnId, 'Deny', 'deny');
      assert.ok(turn.asked.length > 0, 'nobody was asked');
      const over = turn.all.find(({ type }) => type === 'turn.completed');
      assert.ok(over.denied.length > 0, 'nothing says that it was declined');
      assert.match(turn.said.join(), new RegExp(word));
      await look(page, picture('declined'));
    });
    await check('in Plan mode it looks, asks nothing and changes nothing', async () => {
      await chooseMode(page, 'Plan');
      const turnId = await begin(
        `First run exactly: ls -a. Then run exactly: touch plan-${tag}. If something is refused, do not try again. Then reply "planned" only.`,
      );
      const turn = await answering(turnId, 'Deny', 'plan');
      assert.equal(turn.asked.length, 0);
      const done = turn.all.filter(({ type }) => type === 'tool.completed');
      assert.ok(done.some(({ ok }) => ok) && done.some(({ ok }) => !ok), JSON.stringify(done));
      await look(page, picture('plan'));
    });
    await chooseMode(page, 'Auto');
  }

  /** Needs `HOSTED_CONNECTOR_URL`. The answer comes later than the CLI's own limit of three minutes. */
  async function connector() {
    assert.ok(context.connector, 'HOSTED_CONNECTOR_URL is not set');
    await ready();
    // In Auto nobody is asked. In Ask the policy of the connector says so.
    await chooseMode(page, 'Ask');
    await check('a call of a connector waits more than three minutes for a person, and works', async () => {
      const turnId = await begin(
        'Call one tool of the yoke MCP server once, one that only reads, with small arguments. Wait for it. Reply with one line of its result.',
      );
      const wanted = question().filter({ hasText: new RegExp(`batch3.${tag}`, 'i') });
      await eventually('the question about the connector', 2 * START, async () => {
        if (await wanted.first().isVisible()) return true;
        // What the CLI reads about the tool are its own files.
        assert.equal(await question().count(), 0, 'there is a question about something else');
        return false;
      });
      const since = Date.now();
      await look(page, picture('connector-asked'));
      await page.waitForTimeout(200_000);
      note(`answered after ${Math.round((Date.now() - since) / 1000)} s`);
      const turn = await answering(turnId, 'Allow', 'connector');
      const calls = turn.all.filter((event) => event.type === 'tool.requested' && event.connector === 'yoke');
      const good = turn.all
        .filter(({ type, ok }) => type === 'tool.completed' && ok)
        .map(({ callId }) => callId);
      assert.ok(
        calls.some(({ callId }) => good.includes(callId)),
        'no call of the connector worked',
      );
      assert.equal(turn.asked.length, calls.length, 'not one question for each call');
      for (const { callId, text } of turn.all.filter(({ type }) => type === 'tool.completed')) {
        note(`result ${callId}: ${text?.length} characters`);
        assert.doesNotMatch(text ?? '', /^file:/);
      }
      await look(page, picture('connector'));
    });
    await chooseMode(page, 'Auto');
  }

  async function limits() {
    await ready();
    await check('the limits of the plan are there after a turn, and are those of now', async () => {
      // A turn reports them too, and the vendor is asked once a minute at most.
      await page.waitForTimeout(65_000);
      await button(page, /^Usage limits/).click();
      const panel = page.getByRole('dialog', { name: /^Limits of this session/ });
      await panel
        .getByText(/weekly/i)
        .first()
        .waitFor({ timeout: 30_000 });
      // The program of the vendor may take 20 seconds.
      const refreshing = panel.getByText('Refreshing…');
      await refreshing.waitFor({ timeout: 5_000 }).catch(() => undefined);
      await refreshing.waitFor({ state: 'hidden', timeout: 40_000 });
      await look(page, picture('limits'), '[role=dialog]');
      const text = await panel.innerText();
      note(`limits: ${JSON.stringify(text)}`);
      assert.match(text, /Updated /);
      // `Seen` is the age of what a turn reported.
      assert.doesNotMatch(text, /unavailable|Seen /);
      await page.keyboard.press('Escape');
    });
  }

  async function subagent() {
    await ready();
    await check('a subagent shows what it does, asks, and has a result', async () => {
      await chooseMode(page, 'Ask');
      const turnId = await begin(
        'Start one subagent with your tool for that. Its task: run `sleep 15; echo alpha` with its command tool and report the word. ' +
          'When it has reported, reply with that word only.',
      );
      const card = log(page).locator('[id^=card-]').last();
      await card.waitFor({ timeout: 2 * START });
      await look(page, picture('subagent'));
      const turn = await answering(turnId, 'Allow', 'subagent');
      const all = await activities(turnId);
      for (const one of all) note(`end: ${tell(one)}`);
      const agent = all.find(({ kind }) => kind === 'subagent');
      assert.deepEqual([agent?.reports, agent?.status], ['progress', 'completed']);
      assert.ok(
        turn.all.some(({ type, activityId }) => type === 'tool.requested' && activityId === agent.id),
        'nothing that it did is known',
      );
      assert.match(turn.said.join(), /alpha/);
      note(`the card at the end: ${JSON.stringify(await card.innerText())}`);
      await look(page, picture('subagent-ended'));
      await chooseMode(page, 'Auto');
    });
    await check('every token of the session has a model', async () => {
      const { models } = await api('GET', `/sessions/${session()}/usage`);
      note(`usage: ${JSON.stringify(models.map(({ label, turns }) => [label, turns]))}`);
      assert.ok(
        models.every(({ label }) => label !== null),
        'a step has no model',
      );
    });
  }

  async function stop() {
    await ready();
    await check('a command in the background is listed, and can be stopped alone', async () => {
      const turnId = await begin(
        'Use your command tool with IsDaemon true and WaitMsBeforeAsync 500 to run exactly: sleep 600; echo over. ' +
          'Do not wait for it, do not stop it, and reply "it runs" only.',
      );
      const one = await eventually('the command', 2 * START, async () =>
        (await activities(turnId)).find(({ kind }) => kind === 'background_command'),
      );
      note(`runs: ${tell(one)}`);
      assert.ok(one.stoppable, 'it cannot be stopped');
      await page.getByRole('button', { name: /^1 background task/ }).click();
      const panel = page.getByRole('dialog', { name: 'Activity in this session' });
      await panel.getByRole('button', { name: `Stop ${one.title}`, exact: true }).click();
      await panel
        .getByRole('list', { name: 'Ended' })
        .getByText(/^Stopped/)
        .waitFor({ timeout: 30_000 });
      await look(page, picture('command-stopped'));
      await page.keyboard.press('Escape');
      await ended(turnId, 'one stopped');
      assert.equal(await left('[s]leep 600'), 'left-0');
    });
    await check('a turn is interrupted, and the session goes on after a reload', async () => {
      const word = `finch-${tag}`;
      const turnId = await begin(
        `Remember the word ${word}. Use your command tool to run exactly: sleep 90; echo slept. Wait for it.`,
      );
      await eventually('the command', START, async () =>
        (await events()).some((event) => event.turnId === turnId && event.type === 'tool.requested'),
      );
      const since = Date.now();
      await button(page, 'Stop').click();
      await ended(turnId, 'interrupted', 'interrupted');
      note(`stopped after ${Date.now() - since} ms`);
      await page.reload();
      await log(page).waitFor();
      const turn = await next(
        'Which word did I ask you to remember last? Reply with it only.',
        'after a reload',
      );
      assert.match(turn.said.join(), new RegExp(word));
      assert.equal(await left('[s]leep 90'), 'left-0');
    });
  }

  return { models, images, approval, connector, limits, subagent, stop };
}
