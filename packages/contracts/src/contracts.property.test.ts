import { expect, it } from 'vitest';
import { z } from 'zod';
import * as contracts from './index.ts';
import { arbitraryOf, fc, runs } from './testing/index.ts';

/** Read from an address, where everything is text. What they become is never sent on. */
const ADDRESSES = ['AccessStreamQuery', 'GitRepositoryQuery', 'OpenPreviewQuery'];

const schemas = Object.entries(contracts).flatMap(([name, value]): [string, z.ZodType][] =>
  value instanceof z.ZodType && !ADDRESSES.includes(name) ? [[name, value]] : [],
);

// One side checks what it sends, the other what it reads, and a stored payload is read again much later.
it.each(schemas)('%s says the same after it was sent and read again', (_name, schema) => {
  fc.assert(
    fc.property(arbitraryOf(schema), (input) => {
      const sent = schema.parse(input);
      fc.pre(sent !== undefined);
      expect(schema.parse(JSON.parse(JSON.stringify(sent)))).toEqual(sent);
    }),
    runs(0.25),
  );
});
