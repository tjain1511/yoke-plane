import { setTimeout as sleep } from 'node:timers/promises';
import { type Activity, ActivityOutput, BackgroundProcess, page, SessionListItem } from '@yoke/contracts';
import { beforeAll, expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { EventStream } from '../support/event-stream.ts';
import { CLOCK_DELAY, IDLE, PROMPT, START, until } from '../support/settings.ts';

let member: Browser;
beforeAll(async () => {
  member = await Browser.signIn('member');
});

const agent = (title: string, ...steps: unknown[]) => `/agent ${JSON.stringify({ title, do: steps })}`;
const command = (what: string, seconds: number) =>
  `/background ${JSON.stringify({ command: what, seconds })}`;

/** What somebody sees who opens the session now. */
async function opened(conversation: Conversation) {
  const stream = await EventStream.open(member, `${conversation.path}/events`);
  const snapshot = await stream.next('snapshot', PROMPT);
  stream.close();
  return snapshot;
}
const newest = (conversation: Conversation) =>
  new Map<string, Activity>(
    conversation.stream.all('activity.updated').map(({ activity }) => [activity.id, activity]),
  );
const waits = (conversation: Conversation) =>
  conversation.stream.next('agent.state', START, ({ state }) => state === 'waiting');

it('shows what runs next to the agent, live and to whoever opens the session later (R28)', async () => {
  const conversation = await Conversation.start(
    member,
    [agent('Look around', { wait: 4 }, 'Nothing here'), command('pnpm test', 3), 'They run.'].join('\n'),
  );
  const turnId = await conversation.firstTurn();
  await waits(conversation);

  const during = await opened(conversation);
  expect(during.activeTurn).toEqual({ id: turnId, status: 'running', waiting: true });
  expect(during.activities.map(({ kind, title, status }) => [kind, title, status]).sort()).toEqual([
    ['background_command', 'pnpm test', 'running'],
    ['subagent', 'Look around', 'running'],
  ]);
  // The answer is there, and the session still counts as working.
  expect((await conversation.messages()).at(-1)?.body).toBe('Echo: They run.');
  await until('the session to be listed as working', PROMPT, async () => {
    const { items } = await member.get(`${ORG}/sessions`, page(SessionListItem));
    return items.find(({ id }) => id === conversation.id)?.machine?.working;
  });

  expect(await conversation.answer(turnId)).toBe('Echo: They run.\nLook around is done: Nothing here');
  const after = await opened(conversation);
  expect(after.activeTurn).toBeNull();
  const byId = new Map(after.activities.map((activity) => [activity.id, activity]));
  expect(byId).toEqual(newest(conversation));
  expect(byId.get('agent-1')).toMatchObject({ status: 'completed', result: 'Nothing here' });
  expect(byId.get('command-2')).toMatchObject({ status: 'completed', exitCode: 0 });
  expect(conversation.stream.all('activity.output').at(-1)?.tail).toMatch(/line \d+\n$/);
});

const isRunning = (conversation: Conversation) =>
  [...newest(conversation).values()].filter(({ status }) => status === 'running').map(({ id }) => id);
const joined = (conversation: Conversation, turnId: string) =>
  conversation.stream.next('turn.joined', START, (event) => event.turnId === turnId);
const says = (conversation: Conversation, text: string) =>
  conversation.stream.next('message.completed', PROMPT, ({ message }) => message.body.includes(text));

/** Three messages while a command and a subagent run, with a reload in between, and then both end by themselves. */
async function talkMeanwhile(conversation: Conversation, turnId: string) {
  const both = ['agent-1', 'command-2'];
  for (const [index, change] of [{}, { model: 'fake-deep' }, { permissionMode: 'plan' } as const].entries()) {
    const body = `meanwhile ${String(index)}`;
    expect((await joined(conversation, await conversation.send(body, change))).into).toBe(turnId);
    await says(conversation, `Echo: ${body}`);
    expect(isRunning(conversation).sort()).toEqual(both);
    if (index !== 1) continue;
    const again = await opened(conversation);
    expect(again.activities.map(({ status }) => status)).toEqual(['running', 'running']);
    expect(again.activeTurn).toMatchObject({ id: turnId, status: 'running' });
  }
  await conversation.turnEnd(turnId, 40);
  expect(newest(conversation).get('agent-1')).toMatchObject({ ending: 'finished', result: 'Seen' });
  expect(newest(conversation).get('command-2')).toMatchObject({ ending: 'finished', exitCode: 0 });
}
const LONG = [agent('Look', { wait: 25 }, 'Seen'), command('pnpm test', 25)];

it('answers messages while a command and a subagent run, which both go on and finish', async () => {
  const conversation = await Conversation.start(member, LONG.join('\n'));
  const turnId = await conversation.firstTurn();
  await waits(conversation);
  await talkMeanwhile(conversation, turnId);
  const { activeTurn, activities } = await opened(conversation);
  expect(activeTurn).toBeNull();
  expect(activities.map(({ ending }) => ending)).toEqual(['finished', 'finished']);
});

it('stops the agent alone, after which the same is true', async () => {
  const conversation = await Conversation.start(member, [...LONG, '/slow 60'].join('\n'));
  const turnId = await conversation.firstTurn();
  await until('both to run', START, () => isRunning(conversation).length === 2);
  const stop = `${conversation.path}/turns/${turnId}/interrupt`;
  expect(await member.refusal(stop, post({ keepBackground: true }))).toBe('ok');
  const { stopped } = await waits(conversation);
  expect(stopped).toBe(true);
  await talkMeanwhile(conversation, turnId);
});

it('ends a command when a person says so, or with its machine, and not because nothing else happens', async () => {
  const conversation = await Conversation.start(
    member,
    [command('pnpm dev', 600), command('pnpm watch', 600)].join('\n'),
  );
  const turnId = await conversation.firstTurn();
  await waits(conversation);
  const stop = `${conversation.path}/turns/${turnId}/activities/command-1/stop`;
  expect(await member.refusal(stop, post())).toBe('ok');
  await until('the end of one', PROMPT, () => isRunning(conversation).length === 1);
  expect(newest(conversation).get('command-1')).toMatchObject({ ending: 'stopped_by_user' });
  expect(await member.refusal(stop, post())).toBe('409 activity_not_stoppable');

  // A machine with nothing to do would be paused by then.
  await sleep((IDLE + CLOCK_DELAY) * 1_000);
  expect((await conversation.session()).machine).toMatchObject({ status: 'running', generation: 1 });
  expect(isRunning(conversation)).toEqual(['command-2']);

  await conversation.end();
  await conversation.turnEnd(turnId);
  expect(newest(conversation).get('command-2')).toMatchObject({
    ...{ status: 'cancelled', ending: 'machine_ended' },
  });
});

it('reads the output of a real command, sees its process, and ends it from outside', async () => {
  const line = JSON.stringify({ command: 'echo ready; sleep 600; true', seconds: 1, real: true });
  const conversation = await Conversation.start(member, `/background ${line}`);
  const turnId = await conversation.firstTurn();
  await waits(conversation);
  const output = `${conversation.path}/turns/${turnId}/activities/command-1/output`;
  await until('the output of the command', PROMPT, async () => {
    return (await member.get(output, ActivityOutput)).text === 'ready\n';
  });
  const processes = async () =>
    (await member.get(`${conversation.path}/processes`, page(BackgroundProcess))).items;
  // What is younger than some seconds can still be a step of the agent.
  await until('the machine to list the process', START, async () => (await processes()).length === 1);
  const [process] = await processes();
  expect(process?.activity).toEqual({ turnId, id: 'command-1' });
  const stop = `${conversation.path}/processes/${process?.id ?? ''}/stop`;
  expect(await member.refusal(stop, post())).toBe('ok');
  await conversation.turnEnd(turnId);
  expect(newest(conversation).get('command-1')).toMatchObject({ status: 'failed', ending: 'finished' });
  expect(await processes()).toEqual([]);
});
