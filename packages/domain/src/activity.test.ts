import type { Activity, ActivityHarnessEvent, ActivityStart } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import {
  ABOUT_CHARS,
  activityEndingOf,
  endActivity,
  messageAbout,
  nextActivity,
  requestActivityStop,
  takeOverActivity,
} from './activity.ts';

const turnId = '0193f3a0-0000-7000-8000-000000000001';
const at = (second: number) => new Date(Date.UTC(2026, 11, 30, 12, 0, second));
const start: ActivityStart = {
  ...{ id: 'a1', kind: 'subagent', title: 'Read the docs', detail: null, callId: 'call-1', parentId: null },
  ...{ stoppable: true, reports: 'progress' },
};
const begin = (activity = start, now = at(0), current?: Activity): Activity => {
  const result = nextActivity(current, { type: 'activity.started', activity }, { turnId, now });
  if (!result.ok || !result.value) throw new Error('did not start');
  return result.value;
};
type Ended = Extract<ActivityHarnessEvent, { type: 'activity.ended' }>;
const ended = (change: Partial<Ended> = {}): Ended => ({
  ...{ type: 'activity.ended', activityId: 'a1', status: 'completed', ending: 'finished', exitCode: null },
  ...{ result: 'Read 3 files', ...change },
});

describe('what a harness reports', () => {
  it('starts and ends an activity', () => {
    const running = begin();
    expect(running).toMatchObject({ status: 'running', ending: null, startedAt: at(0).toISOString() });
    expect(nextActivity(running, ended(), { turnId, now: at(9) })).toEqual({
      ok: true,
      value: {
        ...running,
        ...{ status: 'completed', ending: 'finished', result: 'Read 3 files', endedAt: at(9).toISOString() },
        lastActivityAt: at(9).toISOString(),
      },
    });
  });

  it('knows how far it is, and keeps what a report leaves out', () => {
    const report = (current: Activity, change: object) =>
      nextActivity(
        current,
        { type: 'activity.progress', activityId: 'a1', ...change },
        { turnId, now: at(4) },
      );
    const first = report(begin({ ...start, model: 'small' }), { tokens: 120 });
    expect(first).toMatchObject({
      value: { tokens: 120, model: 'small', status: 'running', lastActivityAt: at(4).toISOString() },
    });
    if (!first.ok || !first.value) throw new Error('no progress');
    expect(report(first.value, { model: 'large' })).toMatchObject({ value: { tokens: 120, model: 'large' } });
    // A stop that is on its way stays on its way.
    expect(report({ ...first.value, stopping: true }, { tokens: 130 })).toMatchObject({
      value: { stopping: true },
    });
    const over = endActivity(first.value, { by: 'harness', outcome: 'completed' }, at(5));
    expect(report(over, { tokens: 999 })).toEqual({ ok: true, value: null });
  });

  it('changes nothing when it is repeated', () => {
    const running = begin();
    const again = { type: 'activity.started', activity: start } as const;
    expect(nextActivity(running, again, { turnId, now: at(1) })).toEqual({ ok: true, value: null });
    const over = endActivity(running, { by: 'harness', outcome: 'interrupted' }, at(2));
    expect(nextActivity(over, ended(), { turnId, now: at(3) })).toEqual({ ok: true, value: null });
  });

  it('can start again after it ended', () => {
    const over = endActivity(begin(), { by: 'harness', outcome: 'failed' }, at(2));
    expect(begin(start, at(5), over)).toMatchObject({
      ...{ status: 'running', ending: null, endedAt: null, startedAt: at(5).toISOString() },
    });
  });

  it('does not end what never started', () => {
    expect(nextActivity(undefined, ended(), { turnId, now: at(1) })).toMatchObject({ ok: false });
  });

  it('tells a stop that a person asked for from one by the agent', () => {
    const stopped = ended({ status: 'cancelled', ending: 'stopped', result: null });
    const running = begin();
    const asked = requestActivityStop(running);
    if (!asked.ok) throw new Error(asked.error);
    const end = (current: Activity) => nextActivity(current, stopped, { turnId, now: at(1) });
    expect(end(running)).toMatchObject({ value: { ending: 'stopped_by_agent' } });
    expect(end(asked.value)).toMatchObject({ value: { ending: 'stopped_by_user', stopping: false } });
  });
});

describe('the end of the turn', () => {
  it('stops everything that still runs, and says why', () => {
    const running = begin();
    const cases = [
      [{ by: 'harness', outcome: 'completed' }, 'turn_ended'],
      [{ by: 'harness', outcome: 'failed' }, 'turn_ended'],
      [{ by: 'harness', outcome: 'interrupted' }, 'interrupted'],
      [{ by: 'platform' }, 'machine_ended'],
    ] as const;
    for (const [over, ending] of cases) {
      expect(activityEndingOf(over)).toBe(ending);
      expect(endActivity(running, over, at(4))).toMatchObject({
        ...{ status: 'cancelled', ending, endedAt: at(4).toISOString() },
      });
    }
  });

  it('leaves what had ended as it is', () => {
    const over = endActivity(begin(), { by: 'harness', outcome: 'interrupted' }, at(1));
    expect(endActivity(over, { by: 'platform' }, at(9))).toBe(over);
  });

  it('takes an activity of which only the start is reported as done with a completed turn', () => {
    const silent = begin({ ...start, reports: 'start_only' });
    const status = (over: Parameters<typeof endActivity>[1]) => endActivity(silent, over, at(4)).status;
    expect(status({ by: 'harness', outcome: 'completed' })).toBe('completed');
    expect(status({ by: 'harness', outcome: 'failed' })).toBe('cancelled');
    expect(status({ by: 'platform' })).toBe('cancelled');
  });
});

it('stops only what runs and can be stopped, once', () => {
  const running = begin();
  const asked = requestActivityStop(running);
  expect(asked).toEqual({ ok: true, value: { ...running, stopping: true } });
  if (asked.ok) expect(requestActivityStop(asked.value)).toEqual({ ok: false, error: 'already_stopping' });
  expect(requestActivityStop(begin({ ...start, stoppable: false }))).toMatchObject({
    error: 'not_stoppable',
  });
  const over = endActivity(running, { by: 'harness', outcome: 'completed' }, at(1));
  expect(requestActivityStop(over)).toEqual({ ok: false, error: 'ended' });
});

describe('what a person says about it', () => {
  it('goes to an agent that runs and can be talked to', () => {
    const open = begin({ ...start, takesMessages: true });
    expect(takeOverActivity(open)).toMatchObject({ value: { takenOver: true, status: 'running' } });
    expect(takeOverActivity(begin())).toEqual({ ok: false, error: 'takes_no_messages' });
    const over = endActivity(open, { by: 'harness', outcome: 'completed' }, at(2));
    expect(takeOverActivity(over)).toEqual({ ok: false, error: 'ended' });
  });

  it('is put behind what is known of it', () => {
    const over = nextActivity(begin(), ended(), { turnId, now: at(9) });
    if (!over.ok || !over.value) throw new Error('did not end');
    // The result is also what it said last.
    const text = messageAbout(over.value, ['Looking.', 'Read 3 files'], 'Which files?');
    expect(text).toContain('the subagent "Read the docs", which ended (completed)');
    expect(text.match(/Read 3 files/g)).toHaveLength(1);
    expect(text.endsWith('\nWhich files?')).toBe(true);
  });

  it('keeps the end of much that it wrote', () => {
    const text = messageAbout(begin(), [`first ${'x'.repeat(ABOUT_CHARS)} last`], 'Well?');
    expect(text).toContain(' last');
    expect(text).not.toContain('first');
    expect(text).toContain('still runs');
  });
});
