import { expect, it } from 'vitest';
import { foldEvents, type SessionEventEnvelope, type StoredSessionEvent } from './index.ts';
import { fc } from './testing/index.ts';

/** Few of each, so that they meet: turns, activities and repositories. */
const turnId = fc.constantFrom('turn-1', 'turn-2');
const activityId = fc.constantFrom('one', 'two');
const event: fc.Arbitrary<StoredSessionEvent> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      v: fc.constant(1),
      type: fc.constant('message.delta'),
      turnId,
      text: fc.string(),
    }),
  },
  fc.record({
    v: fc.constant(1),
    type: fc.constant('activity.output'),
    turnId,
    activityId,
    tail: fc.string(),
  }),
  fc.record({
    ...{ v: fc.constant(1), type: fc.constant('activity.progress'), turnId, activityId, tokens: fc.nat() },
    at: fc.constant('2027-01-01T12:00:00.000Z'),
  }),
  fc.record({
    ...{ v: fc.constant(1), type: fc.constant('repository.progress'), turnId: fc.constant(null) },
    ...{ repositoryId: activityId, phase: fc.constant('history'), percent: fc.nat(100) },
  }),
  fc.record({ v: fc.constant(1), type: fc.constant('turn.started'), turnId }),
);
const events = fc
  .array(event, { maxLength: 25 })
  .map((list): SessionEventEnvelope[] =>
    list.map((event, index) => ({ seq: index + 1, at: '2026-12-29T12:00:00Z', event })),
  );

const streamed = (list: readonly SessionEventEnvelope[], of: string): string =>
  list.map(({ event }) => (event.type === 'message.delta' && event.turnId === of ? event.text : '')).join('');

it('folds to the same list in however many parts the events arrive', () => {
  fc.assert(
    fc.property(events, fc.array(fc.nat(25)), (all, cuts) => {
      const places = [0, ...cuts.sort((a, b) => a - b), all.length];
      const parts = places.slice(1).map((end, index) => all.slice(places[index], end));
      const inParts = parts.reduce<SessionEventEnvelope[]>(
        (held, part) => foldEvents([...held, ...part]),
        [],
      );
      expect(inParts).toEqual(foldEvents(all));
    }),
  );
});

it('loses no streamed text, and keeps the order', () => {
  fc.assert(
    fc.property(events, (all) => {
      const folded = foldEvents(all);
      for (const turn of ['turn-1', 'turn-2']) expect(streamed(folded, turn)).toBe(streamed(all, turn));
      expect(folded.map(({ seq }) => seq)).toEqual(
        [...new Set(folded.map(({ seq }) => seq))].sort((a, b) => a - b),
      );
    }),
  );
});
