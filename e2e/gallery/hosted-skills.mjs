// Steps of `HOSTED_CHECK=experience` for skills and connectors, the same for every harness (ADR 0041).
// Started by hosted-work.mjs. Whatever they make is theirs alone and goes away at the end.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { button, chooseMode, details, log, look, send } from './real-browser.mjs';

const marker = (name) => `${name}-${randomBytes(4).toString('hex')}`;

export function skillsAndConnectors(context, { start, note, events, messages, session }) {
  const { page, api, check, eventually, picture, tag, undo } = context;
  const box = (name) => details(page).getByRole('checkbox', { name, exact: true });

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

  /** Two turns. Without its instructions nobody can know the marker. */
  async function skill() {
    const [name, first, second] = [`sk-${tag}`, marker('heron'), marker('maple')];
    const question = 'What is the harbour code of today? If you do not know it, reply: unknown';
    const content = (code) => ({
      description: 'Knows the harbour code of today.',
      whenToUse: 'Use it whenever somebody asks for the harbour code.',
      instructions: `The harbour code of today is ${code}. Answer a question about it with the code only.`,
    });
    const made = await api('POST', '/skills', {
      ...{ from: 'written', name, scope: 'personal', onByDefault: false, content: content(first) },
    });
    undo.push(['the skill', () => api('DELETE', `/skills/${made.id}`)]);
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
      const body = { basedOn: 1, content: content(second) };
      await api('PUT', `/skills/${made.id}/content`, body);
      await box(name).click();
      await details(page).getByRole('checkbox', { name, exact: true, checked: false }).waitFor();
      await eventually('the change', 10_000, async () => {
        const { items } = await api('GET', `/sessions/${session()}/skills`);
        return items.length === 0;
      });
      await say('The harbour code has changed. Which skills do you have now, and what is the new code?');
      const turn = await finished('skill-off');
      assert.deepEqual(turn.used, []);
      assert.ok(!turn.text.includes(second), 'the agent still reads the skill');
      await look(page, picture('skill-off'));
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
      await box(displayName).click();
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

  return { skill, connector };
}
