// Steps of `HOSTED_CHECK=experience` for what runs next to a real agent: a subagent and a long command, looked
// at by themselves in the panel, and a process that no agent knows of any more.
import assert from 'node:assert/strict';
import { button, look, send } from './real-browser.mjs';
import { openTab, sessionPanel } from './session-panel.mjs';

const START = 90_000;
const COMMAND = 'i=0; while [ $i -lt 400 ]; do echo tick-$i; i=$((i+1)); sleep 2; done';

export function background(context, tools) {
  const { page, api, check, eventually, picture, tag, kind } = context;
  const { start, note, ended, lastTurn, session, activities, tell } = tools;
  const panel = () => sessionPanel(page);
  const isCodex = kind === 'codex';
  // Here a subagent ends only with its turn or by itself.
  const agentStops = kind !== 'antigravity';
  const open =
    'with your command tool and a yield time of one second, so that it returns while the command runs, no `&`';
  const work =
    `${isCodex ? 'Spawn one agent that runs' : 'In one step: start one subagent in the background that runs'} ` +
    `\`sleep ${agentStops ? 400 : 75}; echo alpha\` and reports the word. Then run ` +
    `${isCodex ? 'this yourself' : 'this as a background command of your own'}, exactly as it is: \`${COMMAND}\`` +
    `${isCodex ? `, ${open}` : ''}. Do not wait for either of them: reply "started" at once.`;
  const overview = async () =>
    (await openTab(page, 'Overview')).getByRole('list', { name: 'Background work' });
  const processes = async () => (await api('GET', `/sessions/${session()}/processes`)).items;
  const running = async (turnId, wanted) =>
    (await activities(turnId)).find((one) => one.kind === wanted && one.status === 'running');

  /** A connection that everybody gets may not work at the moment, and is not what this is about. */
  async function withoutConnections() {
    const connections = button(page, /^Connections:/);
    if ((await connections.count()) === 0) return;
    await connections.click();
    const chosen = page.getByRole('checkbox', { checked: true });
    while ((await chosen.count()) > 0) await chosen.first().click();
    await page.keyboard.press('Escape');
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
        await withoutConnections();
        await page.getByRole('textbox', { name: 'Message' }).focus();
        await page.keyboard.insertText(`bg ${tag}: ${work}`);
      });
      turnId = await lastTurn();
      await eventually('both of them', 4 * START, async () => {
        const { status } = await api('GET', `/sessions/${session()}/turns/${turnId}`);
        assert.notEqual(status, 'failed');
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
      assert.equal(await button(panel(), `Stop ${agent.title}`).count(), agentStops ? 1 : 0);
    });
    await check('the machine knows the process of the command, and Stop ends it there', async () => {
      await button(panel(), 'Back to the overview').click();
      const mine = async () => (await processes()).filter(({ command: text }) => text.includes('tick-'));
      await eventually('the process', 60_000, async () => (await mine()).length > 0);
      for (const one of await processes()) note(`process: ${JSON.stringify(one).slice(0, 300)}`);
      for (const one of agentStops ? [agent, command] : [command]) {
        await (await overview()).getByRole('button', { name: `Stop ${one.title}`, exact: true }).click();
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
      const left = (await overview()).getByRole('listitem').filter({ hasText: 'sleep 4321' });
      await left.getByText(/^Left running/).waitFor({ timeout: START });
      await look(page, picture('background-left'));
      await left.getByRole('button', { name: /^Stop/ }).click();
      await button(page.getByRole('alertdialog'), 'Stop it').click();
      await left.waitFor({ state: 'detached', timeout: START });
      assert.ok(!(await processes()).some(({ command }) => command.includes('sleep 4321')));
    });
  }

  /** Needs a command and an agent that are still there after three answers of a real model. */
  async function talkMeanwhile() {
    await check('three messages are answered while a subagent and a command go on', async () => {
      await start(async () => {
        await withoutConnections();
        await page.getByRole('textbox', { name: 'Message' }).focus();
        await page.keyboard.insertText(`bg ${tag}: ${work}`);
      });
      const turnId = await lastTurn();
      const both = () => Promise.all(['subagent', 'background_command'].map((one) => running(turnId, one)));
      await eventually('both of them', 4 * START, async () => (await both()).every(Boolean));
      for (const word of ['one', 'two', 'three']) {
        await send(page, `Reply "${word}" only, at once. Leave everything that runs as it is.`);
        await eventually(`the answer ${word}`, 2 * START, async () =>
          (await api('GET', `/sessions/${session()}/messages?limit=100`)).items.some(
            ({ role, body }) => role === 'assistant' && new RegExp(`\\b${word}\\b`, 'i').test(body),
          ),
        );
        const now = await both();
        for (const one of now) note(`after ${word}: ${one ? tell(one) : 'ended'}`);
        assert.ok(now.every(Boolean));
        if (word === 'two') await page.reload();
      }
      assert.equal((await api('GET', `/sessions/${session()}/turns/${turnId}`)).status, 'running');
      await look(page, picture('background-messages'));
    });
  }

  return {
    'background-messages': talkMeanwhile,
    background: async () => {
      await besideTheAgent();
      await leftBehind();
    },
  };
}
