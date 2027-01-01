import { expect, it } from 'vitest';
import { foldEvents, type SessionEventEnvelope, type StoredSessionEvent } from './index.ts';

const turn = (n: number) => `0193f3a0-0000-7000-8000-00000000000${String(n)}`;
const delta = (text: string, turnId = turn(1)): StoredSessionEvent => ({
  v: 1,
  type: 'message.delta',
  turnId,
  text,
});
const started: StoredSessionEvent = { v: 1, type: 'turn.started', turnId: turn(1) };
const numbered = (...events: StoredSessionEvent[]): SessionEventEnvelope[] =>
  events.map((event, index) => ({ seq: index + 1, at: '2026-12-29T12:00:00Z', event }));
const shape = (events: SessionEventEnvelope[]) =>
  events.map(({ seq, event }) => [seq, event.type === 'message.delta' ? event.text : event.type]);

const EVENTS = numbered(
  started,
  delta('a'),
  delta('b'),
  delta('other', turn(2)),
  delta('c'),
  started,
  delta('\n'),
  delta('d'),
);

it('joins streamed text where nothing else happened, in the place of its first piece', () => {
  expect(shape(foldEvents(EVENTS))).toEqual([
    [1, 'turn.started'],
    [2, 'ab'],
    [4, 'other'],
    [5, 'c'],
    [6, 'turn.started'],
    [7, '\nd'],
  ]);
  expect(foldEvents([])).toEqual([]);
});

it('gives the same list however the events arrive', () => {
  for (let cut = 0; cut <= EVENTS.length; cut += 1) {
    expect(foldEvents([...foldEvents(EVENTS.slice(0, cut)), ...EVENTS.slice(cut)])).toEqual(
      foldEvents(EVENTS),
    );
  }
});

it('keeps how far an agent is once, and apart from its output', () => {
  const at = '2027-01-01T12:00:00.000Z';
  const progress = (tokens: number): StoredSessionEvent => ({
    ...{ v: 1, type: 'activity.progress', turnId: turn(1), activityId: 'one', tokens, at },
  });
  const output: StoredSessionEvent = {
    ...{ v: 1, type: 'activity.output', turnId: turn(1), activityId: 'one', tail: 'x' },
  };
  const folded = foldEvents(numbered(progress(1), output, delta('a'), progress(2), delta('b')));
  expect(folded.map(({ event }) => event.type)).toEqual([
    'activity.output',
    'message.delta',
    'activity.progress',
    'message.delta',
  ]);
  expect(folded.at(-2)?.event).toMatchObject({ tokens: 2 });
});

it('keeps only the newest output of each activity, however the events arrive', () => {
  const output = (activityId: string, tail: string): StoredSessionEvent => ({
    ...{ v: 1, type: 'activity.output', turnId: turn(1), activityId, tail },
  });
  const events = numbered(
    delta('a'),
    output('one', '1'),
    delta('b'),
    output('two', '1'),
    output('one', '12'),
    delta('c'),
    delta('d'),
  );
  const tails = foldEvents(events).map(({ seq, event }) => [
    seq,
    'tail' in event ? event.tail : shape([{ seq, at: '', event }])[0]?.[1],
  ]);
  expect(tails).toEqual([
    [1, 'ab'],
    [4, '1'],
    [5, '12'],
    [6, 'cd'],
  ]);
  for (let cut = 0; cut <= events.length; cut += 1) {
    expect(foldEvents([...foldEvents(events.slice(0, cut)), ...events.slice(cut)])).toEqual(
      foldEvents(events),
    );
  }
});

it('keeps only the newest state of each clone', () => {
  const progress = (n: number, percent: number): StoredSessionEvent => ({
    ...{ v: 1, type: 'repository.progress', turnId: null, repositoryId: turn(n), phase: 'history', percent },
  });
  const events = numbered(progress(1, 10), progress(2, 5), delta('a'), progress(1, 60), delta('b'));
  expect(foldEvents(events).map(({ seq }) => seq)).toEqual([2, 3, 4, 5]);
  expect(foldEvents([...foldEvents(events.slice(0, 3)), ...events.slice(3)])).toEqual(foldEvents(events));
});
