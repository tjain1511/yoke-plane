import { type Activity, ActivityOutput, BackgroundProcess, page, SessionListItem } from '@yoke/contracts';
import { beforeAll, expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { EventStream } from '../support/event-stream.ts';
import { IDLE, PROMPT, START, until } from '../support/settings.ts';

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

it('stops one, ends a forgotten command after the idle time, and none outlives its machine', async () => {
  const conversation = await Conversation.start(
    member,
    [command('pnpm dev', 600), command('pnpm watch', 600)].join('\n'),
  );
  const turnId = await conversation.firstTurn();
  await waits(conversation);
  const stop = `${conversation.path}/turns/${turnId}/activities/command-1/stop`;
  expect(await member.refusal(stop, post())).toBe('ok');
  await conversation.turnEnd(turnId, IDLE + START);
  expect(newest(conversation).get('command-1')).toMatchObject({ ending: 'stopped_by_user' });
  expect(newest(conversation).get('command-2')).toMatchObject({ ending: 'time_limit' });
  expect(await member.refusal(stop, post())).toBe('409 activity_not_stoppable');

  // Another message ends a server, and waits for a subagent.
  const second = await conversation.send([agent('Look', { wait: 1 }, 'Seen'), command('x', 600)].join('\n'));
  await conversation.stream.next('activity.updated', PROMPT, (event) => event.turnId === second);
  expect(await conversation.ask('next')).toBe('Echo: next');
  expect(newest(conversation).get('agent-1')).toMatchObject({ status: 'completed', result: 'Seen' });
  expect(newest(conversation).get('command-2')).toMatchObject({ turnId: second, ending: 'next_message' });

  const third = await conversation.send(command('pnpm dev', 600));
  await conversation.stream.next('activity.updated', PROMPT, (event) => event.turnId === third);
  await conversation.end();
  await conversation.turnEnd(third);
  expect(newest(conversation).get('command-1')).toMatchObject({
    ...{ turnId: third, status: 'cancelled', ending: 'machine_ended' },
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
