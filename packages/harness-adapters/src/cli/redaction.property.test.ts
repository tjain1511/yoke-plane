import { fc } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';
import { SecretFilter } from './redaction.ts';

/** Of few letters, so that secrets contain each other, overlap and begin alike. */
const letters = (minLength: number, maxLength: number) =>
  fc.string({ unit: fc.constantFrom('a', 'b', '"'), minLength, maxLength });
const secrets = fc.array(letters(6, 9), { minLength: 1, maxLength: 3 });
const pieces = (secrets: readonly string[]) =>
  fc
    .array(fc.oneof(letters(0, 4), fc.constantFrom(...secrets)), { maxLength: 8 })
    .map((parts) => parts.join(''));
const streamed = secrets.chain((secrets) =>
  fc.record({ secrets: fc.constant(secrets), text: pieces(secrets), cuts: fc.array(fc.nat(60)) }),
);

it('streamed text is the same as the whole of it without its secrets, wherever it is cut', () => {
  fc.assert(
    fc.property(streamed, ({ secrets, text, cuts }) => {
      const filter = new SecretFilter(Object.fromEntries(secrets.map((one, at) => [`S${String(at)}`, one])));
      const places = [0, ...cuts.sort((a, b) => a - b), text.length];
      const shown = places.slice(1).map((end, at) => filter.delta(text.slice(places[at], end)));
      expect([...shown, filter.flush()].join('')).toBe(filter.text(text));
    }),
  );
});
