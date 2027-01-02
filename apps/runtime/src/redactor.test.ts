import { fc } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';
import { Redactor } from './redactor.ts';

it('overwrites a value whole that contains another one', () => {
  const redactor = new Redactor();
  redactor.remember('turn', ['token-1', 'token-1-and-more']);
  const content = Buffer.from('a token-1-and-more b');
  redactor.bytes(content);
  expect(content.toString()).toBe('a **************** b');
});

/** Of few letters, so that values contain each other and come next to each other. */
const value = fc.string({ unit: fc.constantFrom('a', 'é', '"', '\\', '\n'), minLength: 6, maxLength: 9 });
const filler = fc.string({ unit: fc.constantFrom('x', '-', ' '), maxLength: 4 });
const known = fc.array(value, { minLength: 1, maxLength: 4 }).chain((values) =>
  fc.record({
    values: fc.constant(values),
    pieces: fc.array(fc.record({ before: filler, secret: fc.constantFrom(...values) }), { maxLength: 5 }),
  }),
);

it('leaves nothing of a value in a text, in JSON or in a file, and everything around it', () => {
  fc.assert(
    fc.property(known, ({ values, pieces }) => {
      const redactor = new Redactor();
      redactor.remember('turn', values);
      // Two next to each other can look like a third one. Then it is not certain which one goes.
      const apart = pieces.map(({ before, secret }) => ({ before: `${before}|`, secret }));
      const text = apart.map(({ before, secret }) => before + secret).join('');
      const masked = apart.map(({ before }) => `${before}[redacted]`).join('');
      expect(redactor.text(text)).toBe(masked);
      expect(redactor.text(JSON.stringify({ text }))).toBe(JSON.stringify({ text: masked }));
      expect(redactor.value({ [text]: [text] })).toEqual({ [masked]: [masked] });
      const content = Buffer.from(text);
      redactor.bytes(content);
      const stars = apart.map(({ before, secret }) => before + '*'.repeat(Buffer.byteLength(secret)));
      expect(content.toString()).toBe(stars.join(''));
    }),
  );
});
