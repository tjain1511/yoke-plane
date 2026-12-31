// Steps of `HOSTED_CHECK=experience` for skills and connectors, the same for every harness (ADR 0041).
// Started by hosted-work.mjs. Whatever they make is theirs alone and goes away at the end.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { button, chooseMode, log, look, send } from './real-browser.mjs';
import { openRow } from './session-panel.mjs';

export const marker = (name) => `${name}-${randomBytes(4).toString('hex')}`;

/** What the steps for skills and for plugins share: a turn that may ask, and what came of it. */
export function turns({ page, api, eventually, picture }, { note, events, messages, session }) {
  /** What a session has of a kind, by its name. */
  const box = async (kind, name) => (await openRow(page, kind)).getByRole('checkbox', { name, exact: true });

  /** Waits for the turn, and answers what it asks. */
  async function finished(what, answer) {
    const turnId = await eventually(
      'the turn to be there',
      30_000,
      async () => (await messages()).findLast(({ role }) => role === 'user')?.turnId,
    );
    let asked = 0;
    const turn = await eventually(`the end of the turn (${what})`, 420_000, async () => {
      const allow = log(page)
        .getByRole('button', { name: answer ?? 'Allow', exact: true })
        .first();
      if (await allow.isVisible()) {
        assert.ok(answer, `${what}: nothing should ask`);
        asked += 1;
        if (asked === 1) await look(page, picture(`${what}-asked`));
        await allow.click();
      }
      const view = await api('GET', `/sessions/${session()}/turns/${turnId}`);
      return /^(completed|failed|interrupted)$/.test(view.status) && view;
    });
    const all = (await events()).filter((event) => event.turnId === turnId);
    const text = (await messages())
      .filter((message) => message.turnId === turnId && message.role === 'assistant')
      .map(({ body }) => body)
      .join('\n');
    const used = all.flatMap((event) => (event.type === 'skill.used' ? [event.skill] : []));
    note(
      `${what}: ${turn.status}, asked ${asked}, skills ${used.join(' ')}: ${JSON.stringify(text.slice(0, 200))}`,
    );
    assert.equal(turn.status, 'completed');
    const requested = all.filter(({ type }) => type === 'tool.requested');
    return { text, used, asked, all, calls: requested.filter(({ connector }) => connector === 'yoke') };
  }
  /** Says so that the turn before is over, also on the page. */
  async function say(text) {
    await button(page, 'Stop').waitFor({ state: 'detached', timeout: 60_000 });
    const before = (await messages()).length;
    await send(page, text);
    await eventually('the message', 30_000, async () => (await messages()).length > before);
  }

  return { box, finished, say };
}

export function skillsAndConnectors(context, tools) {
  const { page, api, check, eventually, picture, harness, profile, kind, account, org, tag, undo } = context;
  const { start, session, adopt } = tools;
  const { box, finished, say } = turns(context, tools);

  const question = 'What is the harbour code of today? If you do not know it, reply: unknown';
  const content = (code) => ({
    description: 'Knows the harbour code of today.',
    whenToUse: 'Use it whenever somebody asks for the harbour code.',
    instructions: `The harbour code of today is ${code}. Answer a question about it with the code only.`,
  });
  async function create(name, code) {
    const body = { from: 'written', name, scope: 'personal', onByDefault: false, content: content(code) };
    const made = await api('POST', '/skills', body);
    undo.push([`the skill ${name}`, () => api('DELETE', `/skills/${made.id}`)]);
    return made;
  }
  const change = ({ id }, code) =>
    api('PUT', `/skills/${id}/content`, { basedOn: 1, content: content(code) });

  /** Two turns. Without its instructions nobody can know the marker. */
  async function skill() {
    const [name, first, second] = [`sk-${tag}`, marker('heron'), marker('maple')];
    const made = await create(name, first);
    await page.reload();
    await check('a skill of the person is used in a new session, without a question', async () => {
      await start(async () => {
        await button(page, /^Skills:/).click();
        await page.getByRole('checkbox', { name, exact: true }).click();
        await page.keyboard.press('Escape');
        await chooseMode(page, 'Ask');
        await page.getByRole('textbox', { name: 'Message' }).fill(question);
      });
      const turn = await finished('skill');
      assert.ok(turn.text.includes(first), 'the answer is not what the skill says');
      assert.deepEqual(turn.used, [name]);
      await log(page).getByText(`Used the skill ${name}`).waitFor();
      await look(page, picture('skill'));
    });
    await check('switched off in the running session, it is gone', async () => {
      // With another code, so that the answer cannot come from the conversation.
      await change(made, second);
      await (await box('Skills', name)).click();
      await (
        await openRow(page, 'Skills')
      )
        .getByRole('checkbox', { name, exact: true, checked: false })
        .waitFor();
      await eventually('the change', 10_000, async () => {
        const { items } = await api('GET', `/sessions/${session()}/skills`);
        return items.length === 0;
      });
      await say('The harbour code has changed. Which skills do you have now, and what is the new code?');
      // The agent may look for it by itself, which asks like every other command. Nothing is there.
      const turn = await finished('skill-off', 'Allow');
      assert.deepEqual(turn.used, []);
      assert.ok(!turn.text.includes(second), 'the agent still reads the skill');
      await look(page, picture('skill-off'));
    });
  }

  /** Two turns, with a pause between them in which the skill gets a new version. */
  async function pause() {
    const [name, first, second] = [`sk-pause-${tag}`, marker('heron'), marker('maple')];
    const made = await create(name, first);
    const { items: accounts } = await api('GET', '/harness-accounts');
    const { items: projects } = await api('GET', '/projects');
    const { id } = await api('POST', '/sessions', {
      ...{ title: `sk pause ${tag}`, projectId: projects.find(({ slug }) => slug === 'default').id },
      ...{ harness: kind, providerProfileId: profile.id, model: harness.id, reasoningEffort: 'low' },
      harnessAccountId: accounts.find(({ label }) => label === account).id,
      ...{ skillIds: [made.id], permissionMode: 'ask', idleTimeoutSeconds: 60, firstMessage: question },
    });
    adopt(id);
    await page.goto(`${new globalThis.URL(page.url()).origin}/o/${org}/sessions/${id}`);
    await check('a skill is used before a pause', async () => {
      const turn = await finished('skill-before-pause');
      assert.ok(turn.text.includes(first), 'the answer is not what the skill says');
    });
    await check('after a pause the machine has the version that was made meanwhile', async () => {
      const machine = async () => (await api('GET', `/sessions/${id}`)).machine;
      await eventually('the pause', 300_000, async () => (await machine()).status === 'paused');
      const { generation } = await machine();
      await change(made, second);
      await say('Open the skill again: it has a new version. What is the harbour code now?');
      const turn = await finished('skill-after-pause');
      assert.ok(turn.text.includes(second), 'the answer is not what the new version says');
      assert.deepEqual(turn.used, [name]);
      assert.equal((await machine()).generation, generation, 'it is another machine');
      await look(page, picture('skill-after-pause'));
    });
  }

  /** Needs `HOSTED_CONNECTOR_URL`. Two turns. */
  async function connector() {
    assert.ok(context.connector, 'HOSTED_CONNECTOR_URL is not set');
    const { displayName } = context.connector;
    const ask =
      'Call one tool of the yoke MCP server once, one that only reads, with small arguments. If there is none, ' +
      'do nothing else and reply: none. Otherwise reply with one line of its result.';
    await check('a tool of a connector asks in Ask mode, and works after Allow', async () => {
      await start(async () => {
        await chooseMode(page, 'Ask');
        await page.getByRole('textbox', { name: 'Message' }).fill(ask);
      });
      const turn = await finished('connector', 'Allow');
      assert.ok(turn.asked > 0, 'nobody was asked');
      const good = turn.all.filter(({ type, ok }) => type === 'tool.completed' && ok);
      assert.ok(
        turn.calls.some(({ callId }) => good.some((one) => one.callId === callId)),
        'no call worked',
      );
      await look(page, picture('connector'));
    });
    await check('switched off in the running session, its tools are gone', async () => {
      await (await box('Connectors', displayName)).click();
      await eventually('the change', 10_000, async () => {
        const { items } = await api('GET', `/sessions/${session()}/connectors`);
        return items.length === 0;
      });
      await say(ask);
      const turn = await finished('connector-off', 'Allow');
      const good = new Set(
        turn.all.filter(({ type, ok }) => type === 'tool.completed' && ok).map(({ callId }) => callId),
      );
      assert.ok(!turn.calls.some(({ callId }) => good.has(callId)), 'a call still worked');
      await look(page, picture('connector-off'));
    });
  }

  return { skill, 'skill-pause': pause, connector };
}
