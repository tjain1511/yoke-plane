import { randomInt } from 'node:crypto';
import { HarnessAccountView, HarnessView, type HarnessKind, page } from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { EventStream } from '../support/event-stream.ts';
import { DESTROY_DELAY, PROMPT } from '../support/settings.ts';
import { localMachines, query, tablesContaining } from '../support/stack.ts';
import { claudeToken, codexLogin, secrets } from './logins.ts';

/** For one turn of a real model, and for one that has to start the machine too. */
const TURN = 120;

const unique = (word: string) => `${word}-${String(randomInt(100_000, 999_999))}`;
const timings: string[] = [];
async function timed<T>(what: string, work: Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await work;
  timings.push(`${what}: ${((performance.now() - start) / 1000).toFixed(1)} s`);
  return result;
}
afterAll(async () => {
  console.log(['timings', ...timings].join('\n  '));
  const usage = await query<{ line: string }>(
    `select harness || ': ' || turns || ' turns, ' || string_agg(key || ' ' || total, ', ' order by key) as line
     from (select harness, key, sum(value::numeric) as total,
             (select count(*) from turns t join sessions s2 on s2.id = t.session_id
               where s2.harness = s.harness and t.usage is not null) as turns
           from turns join sessions s on s.id = turns.session_id, jsonb_each_text(turns.usage)
           group by harness, key) counts
     group by harness, turns`,
  );
  console.log(['tokens', ...usage.map(({ line }) => line)].join('\n  '));
});

let member: Browser;
beforeAll(async () => {
  member = await Browser.signIn('member');
});

/** Stores a login as the member's own, as the settings page does. */
const addAccount = (harness: HarnessKind, credential: string): Promise<HarnessAccountView> =>
  member.post(`${ORG}/harness-accounts`, HarnessAccountView, {
    harness,
    mode: 'subscription_stored',
    scope: 'personal',
    label: unique(harness),
    credential,
  });

/** What every harness must do the same way: the same test text runs for each. */
function conversationTests(harness: HarnessKind, shellTool: string, credential: string) {
  const marker = unique('yoke-ok');
  const state: { account?: HarnessAccountView; conversation?: Conversation } = {};
  const conversation = () => {
    if (!state.conversation) throw new Error('the session was not started');
    return state.conversation;
  };
  const shell = (command: string) =>
    `Run exactly this shell command, once, and nothing else: ${command}\nThen reply with its output only. If it was not allowed, reply with NOT ALLOWED and stop.`;

  it('starts with a stored subscription, on a machine of its own, and answers', async () => {
    state.account = await addAccount(harness, credential);
    expect(state.account.credential.fingerprint).toMatch(/^[0-9a-f]{8}$/);
    const { items } = await member.get(`${ORG}/harnesses`, page(HarnessView));
    expect(items.find(({ kind }) => kind === harness)).toMatchObject({
      enabled: true,
      accounts: [{ id: state.account.id }],
    });
    state.conversation = await Conversation.start(member, `Reply with exactly: ${marker}`, {
      harness,
      harnessAccountId: state.account.id,
      permissionMode: 'ask',
      keepOpen: true,
    });
    const first = await state.conversation.firstTurn();
    const answer = timed(
      `${harness}: first answer, with the start of the machine`,
      state.conversation.answer(first, TURN),
    );
    expect(await answer).toContain(marker);
    expect((await state.conversation.session()).provider).toMatchObject({ kind: 'local' });
  });

  it('remembers the conversation in the next turn', async () => {
    const answer = timed(
      `${harness}: second answer`,
      conversation().ask('What did I ask you to reply with? Answer with that text only.'),
    );
    expect(await answer).toContain(marker);
  });

  it('runs a command after the user allowed it', async () => {
    const output = unique('allowed');
    const turnId = await conversation().send(shell(`echo ${output}`));
    const question = await timed(`${harness}: until the question`, conversation().approval(turnId, TURN));
    expect(question).toMatchObject({ connector: harness, tool: shellTool, status: 'pending' });
    expect(JSON.stringify(question.arguments)).toContain(output);
    expect((await conversation().session()).machine?.working).toBe(true);
    expect(await conversation().decide(question, 'allow')).toBe('ok');
    expect(await conversation().answer(turnId, TURN)).toContain(output);
    const { stream } = conversation();
    const result = await stream.next('tool.completed', PROMPT, (event) => event.turnId === turnId);
    expect(result).toMatchObject({ callId: question.callId, ok: true });
    expect(result.text).toContain(output);
  });

  it('does not run a command that the user declined', async () => {
    const output = unique('declined');
    const turnId = await conversation().send(shell(`echo ${output}`));
    const question = await conversation().approval(turnId, TURN);
    expect(await conversation().decide(question, 'deny')).toBe('ok');
    expect(await conversation().turnEnd(turnId, TURN)).toMatchObject({
      type: 'turn.completed',
      denied: [`${harness}/${shellTool}`],
    });
    const { stream } = conversation();
    const result = await stream.next('tool.completed', PROMPT, (event) => event.turnId === turnId);
    expect(result).toMatchObject({ ok: false });
  });
  return { state, conversation };
}

const noMachineLeft = async (machineKey: string) => {
  expect((await localMachines()).has(machineKey)).toBe(false);
};

describe('Claude Code', () => {
  const { state, conversation } = conversationTests('claude-code', 'Bash', claudeToken);
  const account = () => `${ORG}/harness-accounts/${state.account?.id ?? ''}`;

  it('stops a long answer when asked, and can go on', async () => {
    const turnId = await conversation().send('Write a story of 1500 words about a lighthouse. Use no tools.');
    await conversation().stream.next('message.delta', TURN, (event) => event.turnId === turnId);
    await member.call(`${conversation().path}/turns/${turnId}/interrupt`, { method: 'POST' });
    const end = await timed('claude-code: until it stopped', conversation().turnEnd(turnId, 30));
    expect(end).toMatchObject({ type: 'turn.interrupted', reason: 'user' });
    const next = unique('after');
    expect(await conversation().ask(`Forget the story. Reply with exactly: ${next}`)).toContain(next);
  });

  it('shows someone who opens the page now everything that happened', async () => {
    const fresh = await EventStream.open(member, `${conversation().path}/events`);
    const snapshot = await fresh.next('snapshot', PROMPT);
    fresh.close();
    const types = snapshot.timeline.map(({ event }) => event.type);
    for (const type of ['message.completed', 'tool.completed', 'approval.resolved', 'turn.interrupted']) {
      expect(types).toContain(type);
    }
    expect(snapshot).toMatchObject({ activeTurn: null, pendingApprovals: [] });
    const asked = (await conversation().messages()).filter(({ role }) => role === 'user');
    expect(snapshot.messages.filter(({ role }) => role === 'user')).toEqual(asked);
  });

  it('uses the stored login of the moment: replaced, then removed', async () => {
    const rotated = await member.post(`${account()}/rotate`, HarnessAccountView, { credential: claudeToken });
    expect(rotated.credential.version).toBe(2);
    const next = unique('rotated');
    expect(await conversation().ask(`Reply with exactly: ${next}`)).toContain(next);

    expect(await member.refusal(account(), { method: 'DELETE' })).toBe('ok');
    const end = await conversation().turnEnd(await conversation().send('Are you still there?'), TURN);
    expect(end).toMatchObject({
      type: 'turn.failed',
      error: expect.stringMatching(/^The claude-code account ".*" of this session was removed\./) as string,
    });
  });

  it('leaves no machine behind', async () => {
    const { machine_key: key } = await conversation().machine();
    expect((await localMachines()).has(key)).toBe(true);
    await conversation().end();
    await timed(
      'claude-code: until the machine was gone',
      conversation().machineToBe('destroyed', DESTROY_DELAY),
    );
    await noMachineLeft(key);
  });
});

describe.skipIf(codexLogin === null)('Codex', () => {
  const { conversation } = conversationTests('codex', 'shell', codexLogin ?? '');

  it('leaves no machine behind', async () => {
    const { machine_key: key } = await conversation().machine();
    await conversation().end();
    await conversation().machineToBe('destroyed', DESTROY_DELAY);
    await noMachineLeft(key);
  });
});

it('never shows a login: not to the browser, not in the database', async () => {
  for (const { name, value } of secrets) {
    expect(await tablesContaining(value), name).toEqual([]);
    expect(
      member.received.some((text) => text.includes(value)),
      name,
    ).toBe(false);
  }
});
