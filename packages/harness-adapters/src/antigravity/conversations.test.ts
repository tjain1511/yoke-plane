import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { Conversations } from './conversations.ts';
import { BRAIN } from './results.ts';

const MAIN = '00000000-0000-4000-8000-000000000001';
const AGENT = '00000000-0000-4000-8000-000000000003';
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true });
});

it('says of a subagent whose command a person stopped that it was stopped, and not that it is done', () => {
  const home = mkdtempSync(join(tmpdir(), 'conversations-'));
  homes.push(home);
  const record = (id: string, line: object) => {
    const directory = join(home, BRAIN, id, '.system_generated/logs');
    mkdirSync(directory, { recursive: true });
    const text = JSON.stringify({ source: 'MODEL', status: 'DONE', ...line });
    appendFileSync(join(directory, 'transcript.jsonl'), `${text}\n`);
  };
  const running = new Map<string, (() => void) | undefined>();
  const ends: [string, object][] = [];
  const nothing = () => undefined;
  const ended = (id: string, end: object) => {
    running.delete(id);
    ends.push([id, end]);
  };
  const conversations = new Conversations(home, {
    readCall: (callId, tool, args) => ({ callId, server: 'antigravity', tool, args }),
    output: new Proxy({}, { get: () => nothing }) as never,
    activities: {
      has: (id) => running.has(id),
      started: ({ id }, stop) => void running.set(id, stop),
      reportOutput: nothing,
      progress: nothing,
    },
    findCommand: () => nothing,
    compacted: nothing,
    stopAgent: nothing,
    ended,
    endedUnheard: ended,
  });

  conversations.open(MAIN, false);
  const answer = { type: 'PLANNER_RESPONSE' };
  record(MAIN, { ...answer, step_index: 1, tool_calls: [{ name: 'invoke_subagent' }] });
  record(MAIN, { type: 'GENERIC', step_index: 2, content: `{ "conversationId": "${AGENT}" }` });
  const sleeps = { name: 'run_command', args: { CommandLine: '"sleep 97"' } };
  record(AGENT, { ...answer, step_index: 1, tool_calls: [sleeps] });
  record(AGENT, { type: 'GENERIC', step_index: 2, content: 'Tool is running as a background task' });
  record(AGENT, { ...answer, step_index: 3, content: 'Waiting for the command to finish.' });
  conversations.scan();
  const command = `${AGENT}/2`;
  expect([...running.keys()]).toEqual([AGENT, command]);

  running.get(command)?.();
  const stopped = { status: 'cancelled', ending: 'stopped', exitCode: null, result: null };
  expect(ends).toEqual([
    [command, stopped],
    [AGENT, stopped],
  ]);
});
