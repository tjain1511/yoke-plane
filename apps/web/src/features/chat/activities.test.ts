import type { Activity } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { activityOf } from '../../testing/snapshot.ts';
import {
  activityState,
  agentState,
  countKinds,
  describeAgent,
  formatElapsed,
  nowDoing,
  nextMessageNote,
  runningOf,
} from './activities.ts';
import { type ActivityPart, type AssistantPart, EMPTY_TIMELINE, type Timeline } from './timeline.ts';

const TURN = '00000000-0000-4000-8000-000000000001';
const activity = (change: Partial<Activity> = {}) => activityOf({ turnId: TURN, id: 'a', ...change });
const command = { kind: 'background_command' } as const;

it('counts by kind', () => {
  expect(countKinds([])).toBe('');
  expect(countKinds([command, { kind: 'subagent' }, { kind: 'subagent' }])).toBe(
    '2 subagents · 1 background task',
  );
});

it('says how long something took', () => {
  expect([-5, 8_900, 65_000, 3_720_000].map(formatElapsed)).toEqual(['0s', '8s', '1m 05s', '1h 02m']);
});

it('says how it ended', () => {
  const ended = (change: Partial<Activity>) => activityState(activity(change));
  expect(ended({})).toBe('Running');
  expect(ended({ stopping: true })).toBe('Stopping');
  expect(ended({ status: 'completed', ending: 'finished' })).toBe('Done');
  expect(ended({ status: 'completed', ending: 'turn_ended' })).toBe('Ended with the turn');
  expect(ended({ status: 'failed', ending: 'finished', exitCode: 3 })).toBe('Failed, exit code 3');
  expect(ended({ status: 'cancelled', ending: 'machine_ended' })).toBe('Ended with the machine');
});

describe('what an activity does now', () => {
  const doing = (change: Partial<Activity>, parts: AssistantPart[] = [], output: string | null = null) => {
    const part: ActivityPart = { type: 'activity', key: 'a', activity: activity(change), parts, output };
    return nowDoing(part, new Map());
  };
  const tool: AssistantPart = {
    ...{ type: 'tool', key: 't', callId: 't', connector: 'x', tool: 'Bash', status: 'running' },
    ...{ arguments: { command: 'pnpm test\npnpm lint' }, output: null, error: null, approval: null },
  };
  const text: AssistantPart = {
    ...{ type: 'text', key: 'm', text: '\nLooking at it\nmore', streaming: false, messageId: null },
  };

  it('is the newest thing it did', () => {
    expect(doing({})).toBe('Starting');
    expect(doing({}, [tool, text])).toBe('Looking at it');
    expect(doing({}, [text, tool])).toBe('Bash: pnpm test');
    expect(doing({}, [{ ...tool, status: 'ok' }])).toBe('Thinking after Bash: pnpm test');
  });
  it('is the last line that a command printed', () => {
    expect(doing(command, [], 'one\ntwo\n\n')).toBe('two');
    expect(doing(command)).toBeNull();
  });
  it('is not made up where the harness says nothing', () => {
    expect(doing({ reports: 'start_only' })).toBe('The agent only reports that it started');
  });
});

it('lists only what runs, from the oldest', () => {
  const at = (minute: number) => `2026-12-29T12:0${String(minute)}:00Z`;
  const ended = (id: string, minute: number) =>
    activity({ id, status: 'completed', ending: 'finished', endedAt: at(minute) });
  const all = [
    ended('old', 1),
    activity({ id: 'late', startedAt: at(3) }),
    ended('new', 4),
    activity({ id: 'early', startedAt: at(2) }),
  ];
  expect(runningOf(all).map(({ id }) => id)).toEqual(['early', 'late']);
});

it('never says that a message waits for the background, or ends it', () => {
  const note = (change: Partial<Timeline>) => nextMessageNote({ ...EMPTY_TIMELINE, ...change });
  const turn = { id: TURN, status: 'running' } as const;
  const activities = [activity(), activity({ id: 'b', ...command })];
  expect(note({})).toBeNull();
  expect(note({ turns: [turn], activities })).toBe('The agent gets this when it is done');
  for (const outdated of [false, true]) {
    expect(note({ turns: [{ ...turn, waiting: true, outdated }], activities })).toBe(
      'The agent gets this now, and what runs goes on',
    );
  }
});

it('says what the agent itself does', () => {
  const says = (change: Partial<Timeline>) => describeAgent(agentState({ ...EMPTY_TIMELINE, ...change }));
  const turn = { id: TURN, status: 'running' } as const;
  const waiting = [{ ...turn, waiting: true }];
  expect(says({})).toBe('Idle');
  expect(says({ turns: [turn], activities: [activity()] })).toBe('Working');
  expect(says({ turns: waiting, activities: [activity(), activity({ id: 'b', ...command })] })).toBe(
    'Answered, waits for 1 subagent',
  );
  expect(says({ turns: waiting, activities: [activity(command)] })).toBe(
    'Answered, waits for 1 background task',
  );
  expect(says({ turns: [{ id: TURN, status: 'awaiting_approval', waiting: true }] })).toBe(
    'Waits for an approval',
  );
});
