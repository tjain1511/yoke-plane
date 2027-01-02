import { fc } from '@yoke/contracts/testing';
import { describe, expect, it } from 'vitest';
import {
  MAX_RENDERED_CHARS,
  MAX_VALUE_CHARS,
  payloadExcerpt,
  renderTemplate,
  templateProblem,
  valueAt,
} from './payload-template.ts';

const name = fc.oneof(
  fc.constantFrom('a', 'b', '$x', 'constructor', '__proto__', 'toString', 'length'),
  fc.stringMatching(/^[\w$-]{1,8}$/),
);
const path = fc.array(name, { minLength: 1, maxLength: 3 }).map((names) => names.join('.'));
/** Everything that means something in a template or in a replacement is in the payload too. */
const text = fc.oneof(
  fc.string({ unit: 'grapheme' }),
  fc.constantFrom('{{a}}', '{{', '}}', '$&', '$1', '$`', "$'", '$$'),
);
const payload = fc.object({
  key: name,
  maxDepth: 3,
  values: [text, fc.integer(), fc.boolean(), fc.constant(null)],
});

describe('a template', () => {
  it('becomes its own words with each value in its place, whatever is in the payload', () => {
    const plain = fc.string({ unit: 'grapheme' }).filter((words) => !/[{}]/.test(words));
    fc.assert(
      fc.property(payload, fc.array(fc.tuple(plain, path)), plain, (data, parts, end) => {
        const template = parts.map(([words, place]) => `${words}{{ ${place} }}`).join('') + end;
        expect(templateProblem(template)).toBeNull();
        const value = (place: string) => {
          const found = valueAt(data, place);
          return typeof found === 'string'
            ? found
            : found === null || found === undefined
              ? ''
              : JSON.stringify(found);
        };
        const expected = parts.map(([words, place]) => words + value(place)).join('') + end;
        expect(renderTemplate(template, data)).toEqual(
          expected.trim() === '' ? { ok: false, error: 'empty' } : { ok: true, value: expected },
        );
      }),
    );
  });

  it('never makes a message that is longer than one may be', () => {
    const sizes = fc.array(fc.nat(MAX_VALUE_CHARS * 2), { minLength: 1, maxLength: 14 });
    fc.assert(
      fc.property(sizes, (lengths) => {
        const data = lengths.map((length) => 'x'.repeat(length));
        const cut = lengths.reduce((sum, length) => sum + Math.min(length, MAX_VALUE_CHARS), 0);
        const result = renderTemplate(data.map((_, index) => `{{${String(index)}}}`).join(''), data);
        if (cut > MAX_RENDERED_CHARS) expect(result).toEqual({ ok: false, error: 'too_long' });
        else expect(result.ok ? result.value.length : 0).toBe(cut);
      }),
    );
  });

  it('reads only what the payload itself has', () => {
    fc.assert(
      fc.property(payload, path, (data, place) => {
        // What came over the network has no other fields than those in its text.
        const sent: unknown = JSON.parse(JSON.stringify(data));
        const found = valueAt(sent, place);
        expect(typeof found).not.toBe('function');
        expect([Object.prototype, Array.prototype]).not.toContain(found);
      }),
    );
  });
});

it('an excerpt is short and has no credential, wherever in the payload one is', () => {
  const secret = fc.constantFrom(
    'ghp_syntheticsynthetic1234',
    'sk-synthetic-synthetic',
    'Bearer synthetic-synthetic',
    'https://ann:synthetic@example.test/',
  );
  const around = fc.constantFrom('', ' ', '\n', '"', '(', ', ');
  const hidden = fc.tuple(around, secret, around).map((parts) => parts.join(''));
  const field = fc.constantFrom('password', 'apiKey', 'client_secret', 'Authorization', 'x-signature');
  const holder = fc.oneof(
    hidden.map((value) => ({ note: value })),
    hidden.map((value) => ['x', [value]]),
    field.map((key) => ({ [key]: 'synthetic' })),
    field.map((key) => ({ [key]: { deep: ['synthetic'] } })),
  );
  fc.assert(
    fc.property(fc.array(fc.oneof(payload, holder)), (data) => {
      const excerpt = payloadExcerpt(data);
      expect(excerpt).not.toContain('synthetic');
      expect(excerpt.length).toBeLessThanOrEqual(2_000);
    }),
  );
});
