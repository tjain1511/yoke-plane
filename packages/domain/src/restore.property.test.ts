import { fc } from '@yoke/contracts/testing';
import { describe, expect, it } from 'vitest';
import {
  buildRestoreContext,
  type RestoreLimits,
  type RetainedMessage,
  splitForRestore,
  summarizeOmitted,
} from './restore.ts';

const image = fc.record({
  ...{ id: fc.uuid(), name: fc.string({ unit: 'grapheme' }), mediaType: fc.constant('image/png' as const) },
  ...{ bytes: fc.nat(), width: fc.nat(), height: fc.nat() },
});
const message: fc.Arbitrary<RetainedMessage> = fc.record(
  {
    role: fc.constantFrom('user', 'assistant', 'system'),
    body: fc.string({ unit: 'grapheme', maxLength: 120 }),
    turnId: fc.constantFrom(null, 'turn-1', 'turn-2', 'turn-3'),
    attachments: fc.array(image, { maxLength: 10 }),
  },
  { requiredKeys: ['role', 'body', 'turnId'] },
);
const messages = fc.array(message, { maxLength: 30 });
const tools = fc
  .dictionary(
    fc.constantFrom('turn-1', 'turn-2'),
    fc.array(fc.string({ unit: 'grapheme', maxLength: 80 }), { maxLength: 12 }),
  )
  .map((names) => new Map(Object.entries(names)));
const limits: fc.Arbitrary<RestoreLimits> = fc.record({
  budgetChars: fc.nat(2_000),
  summaryChars: fc.nat(2_000),
});

const LABELS = { user: 'User', assistant: 'Assistant', system: 'System' } as const;

describe('a conversation that goes on with a new machine', () => {
  it('gets its newest messages back word for word, and is told how many are missing', () => {
    fc.assert(
      fc.property(messages, limits, tools, (all, within, names) => {
        const split = splitForRestore(all, within);
        expect([...split.omitted, ...split.kept]).toEqual(all);
        const { text, omittedMessages } = buildRestoreContext(split, names);
        expect(omittedMessages).toBe(split.omitted.length);
        let rest = text;
        for (const { role, body, attachments = [] } of split.kept.toReversed()) {
          const start = `${LABELS[role]}: ${body}`;
          const at = rest.lastIndexOf(start);
          expect(at).toBeGreaterThan(-1);
          const after = rest.slice(at + start.length);
          expect(after).toMatch(
            attachments.length > 0 ? /^\n?\[Sent with .*, not shown here again\]\n?$/s : /^\n?$/,
          );
          rest = rest.slice(0, at);
        }
      }),
    );
  });

  it('is never given more than its budget, and nothing is left out that would have fitted', () => {
    fc.assert(
      fc.property(messages, limits, tools, (all, within, names) => {
        const split = splitForRestore(all, within);
        const size = (list: readonly RetainedMessage[]) =>
          // What is given back of a message, without the name of its role.
          list.reduce((sum, one) => {
            const { text } = buildRestoreContext({ kept: [one], omitted: [], summaryChars: 0 });
            return sum + text.length - text.indexOf('\n\n') - 2 - LABELS[one.role].length - 2;
          }, 0);
        const summary = summarizeOmitted(split.omitted, names, split.summaryChars);
        expect(size(split.kept) + summary.length).toBeLessThanOrEqual(within.budgetChars);
        const next = split.omitted.at(-1);
        if (next)
          expect(size([next, ...split.kept])).toBeGreaterThan(within.budgetChars - split.summaryChars);
      }),
    );
  });
});

it('a summary stays within every limit and never has half a character', () => {
  fc.assert(
    fc.property(messages, tools, fc.nat(1_500), (omitted, names, limit) => {
      const summary = summarizeOmitted(omitted, names, limit);
      expect(summary.length).toBeLessThanOrEqual(limit);
      // A lone surrogate would not survive UTF-8.
      expect(Buffer.from(summary).toString()).toBe(summary);
    }),
  );
});
