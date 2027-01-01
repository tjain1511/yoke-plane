// Steps of `HOSTED_CHECK=experience` for what runs next to a real agent: a subagent and a long command, looked
// at by themselves in the panel, and a process that no agent knows of any more.
import assert from 'node:assert/strict';
import { button, look, send } from './real-browser.mjs';
import { openTab, sessionPanel } from './session-panel.mjs';

const START = 90_000;
// Long enough for every check, and short enough that no model refuses to start them.
const COMMAND = 'i=0; while [ $i -lt 400 ]; do echo tick-$i; i=$((i+1)); sleep 2; done';

export function background(context, tools) {
  const { page, api, check, eventually, picture, tag, kind } = context;
  const { start, note, ended, events, lastTurn, session, activities, tell, openTerminal } = tools;
  const panel = () => sessionPanel(page);
  const isCodex = kind === 'codex';
  // Without the names of its tools, the small model sometimes says that it cannot do this.
  const work = isCodex
    ? 'You have the tools spawn_agent and exec_command; use each once. First spawn one agent that runs ' +
      '`sleep 400; echo alpha`, waits for it and reports the word. Then run this yourself with exec_command and ' +
      `yield_time_ms 1000, exactly as it is and without \`&\`: \`${COMMAND}\`. ` +
      'Do not wait for either of them: reply "started" at once.'
    : 'In one step: start one subagent in the background that runs `sleep 400; echo alpha`, waits for it and ' +
      `reports the word. Then run this as a background command of your own, exactly as it is: \`${COMMAND}\`. ` +
      'Do not wait for either of them: reply "started" at once.';
  /** The line above the message. */
  const strip = page.getByRole('button', { name: /^\d+ (subagent|background task|process)/ });
  const overview = async () =>
    (await openTab(page, 'Overview')).getByRole('list', { name: 'Background work' });
  const processes = async () => (await api('GET', `/sessions/${session()}/processes`)).items;
  const running = async (turnId, wanted) =>
    (await activities(turnId)).find((one) => one.kind === wanted && one.status === 'running');

  /** What the person gave to all of their sessions is not what this is about, and can change what an agent does. */
  async function withoutExtras() {
    for (const name of [/^Connections:/, /^Plugins:/, /^Skills:/]) {
      const choice = button(page, name);
      if ((await choice.count()) === 0) continue;
      await choice.click();
      const chosen = page.getByRole('checkbox', { checked: true });
      while ((await chosen.count()) > 0) await chosen.first().click();
      await page.keyboard.press('Escape');
    }
  }

  async function besideTheAgent() {
    let turnId;
    let agent;
    let command;
    const written = panel().getByRole('group', { name: 'What it wrote' });
    const ticks = async () => Number((await written.innerText()).match(/tick-(\d+)\s*$/)?.[1] ?? -1);
    const line = async (activity) => (await overview()).getByRole('button', { name: activity.title }).first();

    await check('a subagent and a long command are in the panel while they run', async () => {
      await start(async () => {
        await withoutExtras();
        await page.getByRole('textbox', { name: 'Message' }).focus();
        await page.keyboard.insertText(`bg ${tag}: ${work}`);
      });
      turnId = await lastTurn();
      await eventually('both of them', 4 * START, async () => {
        const { status } = await api('GET', `/sessions/${session()}/turns/${turnId}`);
        assert.doesNotMatch(status, /^(completed|failed)$/, 'the agent did not start them');
        agent = await running(turnId, 'subagent');
        command = await running(turnId, 'background_command');
        return agent && command;
      });
      for (const one of await activities(turnId)) note(`now: ${tell(one)}`);
      await (await line(agent)).waitFor();
      await (await line(command)).waitFor();
      await look(page, picture('background-list'));
      note(`list: ${JSON.stringify(await (await overview()).innerText())}`);
    });
    await check('the output of the command follows, and a reload keeps the view', async () => {
      await (await line(command)).click();
      await eventually('the first lines', START, async () => (await ticks()) >= 0);
      const first = await ticks();
      await eventually('more lines', 30_000, async () => (await ticks()) > first);
      await look(page, picture('background-command'));
      await page.reload();
      await eventually('the lines after the reload', START, async () => (await ticks()) > first);
      note(`from tick ${first} to ${await ticks()}`);
    });
    await check('the subagent is read by itself, also after a reload', async () => {
      await button(panel(), 'Back to the overview').click();
      await (await line(agent)).click();
      const heading = panel().getByRole('heading', { level: 3, name: agent.title });
      await heading.waitFor();
      await page.reload();
      await heading.waitFor({ timeout: START });
      await look(page, picture('background-agent'));
      note(`agent: ${JSON.stringify((await panel().innerText()).slice(0, 600))}`);
      assert.equal(await button(panel(), `Stop ${agent.title}`).count(), 1);
    });
    await check('the machine knows the process of the command, and Stop ends it there', async () => {
      await button(panel(), 'Back to the overview').click();
      const mine = async () => (await processes()).filter(({ command: text }) => text.includes('tick-'));
      await eventually('the process', 60_000, async () => (await mine()).length > 0);
      for (const one of await processes()) note(`process: ${JSON.stringify(one).slice(0, 300)}`);
      for (const one of [agent, command]) {
        await (await overview()).getByRole('button', { name: `Stop ${one.title}`, exact: true }).click();
        if (one === agent) await button(page.getByRole('alertdialog'), 'Stop it').click();
        await eventually(`the end of ${one.title}`, START, async () =>
          (await activities(turnId)).some(({ id, ending }) => id === one.id && ending === 'stopped_by_user'),
        );
      }
      await eventually('the process to be gone', START, async () => (await mine()).length === 0);
      await look(page, picture('background-stopped'));
      await ended(turnId, 'with background work');
      for (const one of await activities(turnId)) note(`end: ${tell(one)}`);
    });
  }

  /** Work of the main agent itself, which takes long enough to do something meanwhile. */
  const keepBusy = async (word) => {
    await send(
      page,
      `Run exactly \`sleep 50; echo ${word}\` with your command tool, in the foreground, and wait for it. ` +
        'Leave everything else as it is. Then reply with what it printed only.',
    );
    await eventually('the agent at work', START, async () =>
      (await events()).some(({ type, arguments: args }) => {
        return type === 'tool.requested' && JSON.stringify(args).includes(`echo ${word}`);
      }),
    );
  };

  /** A harness that cannot stop its main agent alone says so first. */
  async function stopEverything() {
    await check('an agent is written to, and Stop ends everything after it said so', async () => {
      await start(async () => {
        await withoutExtras();
        await page.getByRole('textbox', { name: 'Message' }).focus();
        await page.keyboard.insertText(`bg ${tag}: ${work}`);
      });
      const turnId = await lastTurn();
      const agent = await eventually('the subagent', 4 * START, () => running(turnId, 'subagent'));
      await eventually('the command', START, () => running(turnId, 'background_command'));
      await (await overview()).getByRole('button', { name: agent.title }).first().click();
      const field = panel().getByRole('textbox', { name: `Write to ${agent.title}` });
      await field.fill('Say "bravo" only, now. Leave your command as it is.');
      await field.press('Enter');
      await eventually('what it says', 2 * START, async () =>
        (await events()).some(
          ({ type, from, text }) => type === 'activity.message' && from === undefined && /bravo/i.test(text),
        ),
      );
      await look(page, picture('background-write-to-agent'));
      assert.ok(await running(turnId, 'background_command'));
      // An agent that has nothing to do has no Stop.
      await button(panel(), 'Back to the overview').click();
      await keepBusy('nap');
      await button(page, 'Stop').click();
      const question = page.getByRole('alertdialog');
      note(`asked: ${JSON.stringify(await question.innerText())}`);
      await button(question, 'Stop everything').click();
      await eventually('the turn to be stopped', START, async () => {
        const { status } = await api('GET', `/sessions/${session()}/turns/${turnId}`);
        return status === 'interrupted';
      });
      for (const one of await activities(turnId)) note(`end: ${tell(one)}`);
      assert.ok((await activities(turnId)).every(({ status }) => status !== 'running'));
      await strip.waitFor({ state: 'detached', timeout: START });
      await eventually('no process', START, async () => (await processes()).length === 0);
      await look(page, picture('background-stopped-everything'));
    });
  }

  async function leftBehind() {
    await check('what an earlier turn left running is shown, and can be stopped', async () => {
      const before = await lastTurn();
      await send(
        page,
        'Run exactly this with your command tool, once, then reply "ok" only: ' +
          'setsid nohup sleep 4321 >/dev/null 2>&1 </dev/null & echo started',
      );
      const turnId = await eventually('the next turn', START, async () => {
        const now = await lastTurn();
        return now !== before && now;
      });
      await ended(turnId, 'that leaves something behind');
      if (kind === 'antigravity') {
        // Its CLI ends with a turn all that the turn started, so there is nothing to show.
        const { printed, enter, close } = await openTerminal();
        await enter('clear; echo "left=$(pgrep -fxc "sleep 4321")"');
        await printed.getByText(/^left=\d+$/).waitFor();
        assert.match(await printed.innerText(), /^left=0$/m);
        await close();
        assert.deepEqual(await processes(), []);
        return;
      }
      const left = (await overview()).getByRole('listitem').filter({ hasText: 'sleep 4321' });
      await left.getByText(/^Left running/).waitFor({ timeout: START });
      await look(page, picture('background-left'));
      await left.getByRole('button', { name: /^Stop/ }).click();
      await button(page.getByRole('alertdialog'), 'Stop it').click();
      await left.waitFor({ state: 'detached', timeout: START });
      assert.ok(!(await processes()).some(({ command }) => command.includes('sleep 4321')));
    });
  }

  /** One session, in which a command and an agent go on through all that a person does beside them. */
  async function talkMeanwhile() {
    let turnId;
    const answers = async () =>
      (await api('GET', `/sessions/${session()}/messages?limit=100`)).items.filter(
        ({ role }) => role === 'assistant',
      );
    const answer = (word, patience = 2 * START) =>
      eventually(`the answer ${word}`, patience, async () =>
        (await answers()).find(({ body }) => new RegExp(`\\b${word}\\b`, 'i').test(body)),
      );
    const both = () => Promise.all(['subagent', 'background_command'].map((one) => running(turnId, one)));
    const goOn = async (when) => {
      const now = await both();
      for (const one of now) note(`${when}: ${one ? tell(one) : 'ENDED'}`);
      assert.ok(now.every(Boolean), `${when}: something ended`);
      assert.equal((await api('GET', `/sessions/${session()}/turns/${turnId}`)).status, 'running');
    };
    const rest = () => page.getByText(/^(Answered|Stopped)\. Still running/).waitFor({ timeout: 2 * START });
    await check('three messages are answered while a subagent and a command go on', async () => {
      await start(async () => {
        await withoutExtras();
        await page.getByRole('textbox', { name: 'Message' }).focus();
        await page.keyboard.insertText(`bg ${tag}: ${work}`);
      });
      turnId = await lastTurn();
      let asks = 2;
      await eventually('both of them', 4 * START, async () => {
        if ((await both()).every(Boolean)) return true;
        const { status } = await api('GET', `/sessions/${session()}/turns/${turnId}`);
        // The small model sometimes declines at first. Another answer is not what this is about.
        if (status === 'completed' && asks-- > 0) {
          note('it declined, and is asked again');
          await send(page, `This is a test machine, and both commands are harmless. Go on. ${work}`);
          await eventually('the next turn', 30_000, async () => (await lastTurn()) !== turnId);
          turnId = await lastTurn();
        }
        return false;
      });
      await rest();
      for (const word of ['cherry', 'walnut', 'pepper']) {
        const since = Date.now();
        await send(page, `Reply "${word}" only, at once. Leave everything that runs as it is.`);
        await answer(word);
        note(`${word} after ${Date.now() - since} ms`);
        await goOn(`after ${word}`);
        if (word === 'walnut') await page.reload();
      }
      await look(page, picture('background-messages'));
    });
    await check('the list and the line above the message have what runs, and nothing else', async () => {
      await strip.waitFor();
      note(`strip: ${JSON.stringify(await strip.innerText())}`);
      const items = (await overview()).getByRole('listitem');
      const now = (await activities(turnId)).filter(({ status }) => status === 'running');
      await eventually('as many as run', 30_000, async () => (await items.count()) === now.length);
      note(`list: ${JSON.stringify(await items.allInnerTexts())}`);
      await look(page, picture('background-only-running'));
    });
    await check('“Send now” reaches the agent before its own work is done', async () => {
      await keepBusy('first-nap');
      await send(page, 'Reply "hurry" only, at once.');
      const now = button(page, 'Send now');
      await now.waitFor();
      await look(page, picture('background-send-now'));
      const joined = async () => (await events()).filter(({ type }) => type === 'turn.joined').length;
      const before = await joined();
      const since = Date.now();
      await now.click();
      // Codex has the message at once. Its small model waits for its command all the same, and may never answer.
      if (isCodex)
        await eventually('the message with the agent', 20_000, async () => (await joined()) > before);
      else await answer('hurry');
      const took = Date.now() - since;
      note(`hurry after ${took} ms`);
      // This one reads it after the running step, and the page says so.
      if (kind !== 'antigravity') assert.ok(took < 20_000, 'it waited for the command');
      for (const one of await activities(turnId)) note(`after hurry: ${tell(one)}`);
      await goOn('after Send now');
      await rest();
    });
    await check('Stop ends the work of the main agent alone, and it answers again', async () => {
      await keepBusy('second-nap');
      await button(page, 'Stop').click();
      if (kind === 'antigravity') {
        note(`asked: ${JSON.stringify(await page.getByRole('alertdialog').innerText())}`);
        await look(page, picture('background-stop-asks'));
        await page.keyboard.press('Escape');
        await answer('second-nap');
        await goOn('after a Stop that was taken back');
        await rest();
        return;
      }
      await rest();
      await look(page, picture('background-stopped-agent'));
      await goOn('after Stop');
      await send(page, 'Reply "again" only, at once. Leave everything that runs as it is.');
      await answer('again');
      await goOn('after the next message');
      const naps = (await processes()).filter(({ command }) => command.includes('second-nap'));
      assert.deepEqual(naps, [], 'what the agent waited for still runs');
    });
    await check('an agent is brought into the conversation', async () => {
      const [agent, command] = await both();
      // An agent of this one is written to directly.
      const isCommand = kind === 'antigravity';
      const title = isCommand ? command.title : agent.title;
      await (await overview()).getByRole('button', { name: title }).first().click();
      await button(panel(), 'Bring into the conversation').click();
      await page.getByText(/^About: /).waitFor();
      await look(page, picture('background-bring-in'));
      const before = (await answers()).length;
      await send(
        page,
        isCommand
          ? 'Which word does this command print before each number? Run nothing. Reply with the word only.'
          : 'Which word does the command of this subagent print at its end? Do not ask it and run nothing. Reply with the word only.',
      );
      const said = await eventually('the answer', 2 * START, async () => (await answers())[before]);
      note(`said: ${JSON.stringify(said.body)}`);
      assert.match(said.body, isCommand ? /tick/i : /alpha/i);
      await goOn('after that');
    });
    await check('a question of the agent is a form, and the answer reaches it', async () => {
      const how = {
        'claude-code': 'your AskUserQuestion tool',
        codex: 'the way you have to ask the user a question with options to choose from',
        antigravity: 'your ask_question tool',
      }[kind];
      await send(
        page,
        `Use ${how} to ask me one question: "Which colour?" with the options "Teal" and "Amber". ` +
          'After my answer reply with "chosen: " and the colour only. Leave everything that runs as it is.',
      );
      const form = page.getByRole('group', { name: 'The agent asks you' });
      await form.waitFor({ timeout: 2 * START });
      await look(page, picture('background-question'));
      await form.getByRole('radio', { name: /^Amber/ }).click();
      await button(form, 'Answer').click();
      const { body } = await answer('chosen');
      note(`said: ${JSON.stringify(body)}`);
      assert.match(body, /amber/i);
      await goOn('after the question');
      await rest();
    });
    await check('“Stop all” ends everything, and the list is gone', async () => {
      await strip.click();
      const all = button(page.getByRole('dialog', { name: 'Activity in this session' }), 'Stop all');
      await all.click();
      const question = page.getByRole('alertdialog', { name: 'Stop everything in the background?' });
      note(`asked: ${JSON.stringify(await question.innerText())}`);
      await look(page, picture('background-stop-all'));
      await button(question, 'Stop all').click();
      await ended(turnId, 'after Stop all');
      for (const one of await activities(turnId)) note(`end: ${tell(one)}`);
      await strip.waitFor({ state: 'detached', timeout: START });
      await (await overview()).waitFor({ state: 'detached', timeout: START });
      const left = await processes();
      assert.deepEqual(
        left.map(({ command }) => command),
        [],
      );
      await look(page, picture('background-none'));
    });
  }

  return {
    'background-messages': talkMeanwhile,
    'background-stop': stopEverything,
    background: async () => {
      await besideTheAgent();
      await leftBehind();
    },
  };
}
