import { z } from 'zod';
import { fc } from './fast-check.ts';

/** What zod knows of a schema, as far as it is needed here. */
interface Definition {
  type: string;
  format?: string;
  checks?: { _zod: { def: Check } }[];
  element: z.ZodType;
  entries: Record<string, string>;
  innerType: z.ZodType;
  in: z.ZodType;
  keyType: z.ZodType;
  options: z.ZodType[];
  shape: Record<string, z.ZodType>;
  valueType: z.ZodType;
  values: z.core.util.Literal[];
}
interface Check {
  check: string;
  format?: string;
  pattern?: RegExp;
  minimum?: number;
  maximum?: number;
  value?: number;
}
interface Bounds {
  format: string | undefined;
  patterns: RegExp[];
  minimum: number | undefined;
  maximum: number | undefined;
  hasRule: boolean;
}

/** What the checks of a schema say together. Whether a bound itself is allowed is left to the filter. */
function boundsOf({ format, checks = [] }: Definition): Bounds {
  const bounds: Bounds = {
    ...{ format, patterns: [], minimum: undefined, maximum: undefined, hasRule: false },
  };
  for (const { def } of checks.map(({ _zod }) => _zod)) {
    if (def.check === 'number_format') bounds.format = def.format;
    if (def.check === 'custom') bounds.hasRule = true;
    if (def.pattern) bounds.patterns.push(def.pattern);
    if (['min_length', 'greater_than'].includes(def.check)) bounds.minimum = def.minimum ?? def.value;
    if (['max_length', 'less_than'].includes(def.check)) bounds.maximum = def.maximum ?? def.value;
  }
  return bounds;
}

/** Words with everything in them that is special somewhere: in a shell, in JSON, in YAML or in a path. */
const TEXT = fc.oneof(
  { weight: 3, arbitrary: fc.string({ unit: 'grapheme', maxLength: 30 }) },
  { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 30 }) },
  {
    weight: 1,
    arbitrary: fc.constantFrom("'", '"', '\\', '$(id)', '`', '\n', '\r\n', '\0', '{{a}}', '../..'),
  },
);
/** For rules that cannot be turned around: functions, and patterns that look behind. One that fits each. */
const SAMPLES = fc.constantFrom(
  ...[
    'a',
    'Ada',
    'main',
    'feat/one',
    'acme/web',
    'yoke/{id}-{title}',
    'yoke-{sessionId}',
    '{"Statement":[]}',
  ],
  ...['3000', '8000-8999', '10.20.0.0/16', '10.20.0.5', 'vpn.example.test:51820', 'https://example.test/a'],
);

/**
 * Input that a schema accepts, made from the schema itself, so that a new field is tested without anybody
 * thinking of it. What a refinement refuses is thrown away.
 */
export function arbitraryOf<Schema extends z.ZodType>(schema: Schema): fc.Arbitrary<z.input<Schema>> {
  return inputOf(schema) as fc.Arbitrary<z.input<Schema>>;
}

const known = new WeakMap<z.ZodType, fc.Arbitrary<unknown>>();
function inputOf(schema: z.ZodType): fc.Arbitrary<unknown> {
  const made = known.get(schema) ?? accepted(schema, candidatesFor(schema));
  known.set(schema, made);
  return made;
}

function accepted(schema: z.ZodType, candidates: fc.Arbitrary<unknown>): fc.Arbitrary<unknown> {
  let refused = 0;
  return candidates.filter((value) => {
    const { success } = schema.safeParse(value);
    refused = success ? 0 : refused + 1;
    // Without this a schema that nothing fits would be tried for ever.
    if (refused > 10_000)
      throw new Error(`found nothing that fits: ${JSON.stringify(z.toJSONSchema(schema))}`);
    return success;
  });
}

function candidatesFor(schema: z.ZodType): fc.Arbitrary<unknown> {
  const definition = schema._zod.def as unknown as Definition;
  const bounds = boundsOf(definition);
  switch (definition.type) {
    case 'string':
      return strings(bounds);
    case 'number':
      return numbers(bounds);
    case 'boolean':
      return fc.boolean();
    case 'null':
      return fc.constant(null);
    case 'unknown':
      return fc.json({ maxDepth: 2 }).map((text): unknown => JSON.parse(text));
    case 'literal':
      return fc.constantFrom(...definition.values);
    case 'enum':
      return fc.constantFrom(...Object.values(definition.entries));
    case 'nonoptional':
      return inputOf(definition.innerType);
    case 'nullable':
      return fc.option(inputOf(definition.innerType));
    case 'optional':
    case 'default':
      return fc.option(inputOf(definition.innerType), { nil: undefined });
    case 'union':
      return fc.oneof(...definition.options.map(inputOf));
    case 'array':
      return fc.array(inputOf(definition.element), {
        minLength: bounds.minimum ?? 0,
        maxLength: Math.min(bounds.maximum ?? 4, (bounds.minimum ?? 0) + 4),
      });
    case 'record':
      return fc.dictionary(
        inputOf(definition.keyType) as fc.Arbitrary<string>,
        inputOf(definition.valueType),
        {
          maxKeys: 4,
        },
      );
    case 'object':
      return objects(definition.shape);
    case 'pipe':
      return inputOf(definition.in);
    default:
      throw new Error(`no values are made for the type "${definition.type}" yet`);
  }
}

/** A field that may be missing is missing, and never there as `undefined`, as in JSON. */
function objects(shape: Record<string, z.ZodType>): fc.Arbitrary<unknown> {
  const fields = Object.entries(shape).map(([name, field]) => [name, inputOf(field)] as const);
  return fc
    .record(Object.fromEntries(fields))
    .map((value) => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)));
}

function numbers({ format, minimum, maximum }: Bounds): fc.Arbitrary<number> {
  const min = minimum ?? -1_000_000;
  const max = maximum ?? Math.max(min, 0) + 1_000_000;
  return format === 'safeint'
    ? fc.integer({ min: Math.ceil(min), max: Math.floor(max) })
    : // JSON has no minus zero.
      fc.double({ min, max, noNaN: true }).map((value) => value + 0);
}

function strings({ format, minimum = 0, maximum, patterns, hasRule }: Bounds): fc.Arbitrary<string> {
  switch (format) {
    case 'uuid':
      return fc.uuid();
    case 'datetime':
      return fc
        .date({ min: new Date(0), max: new Date('2100-01-01'), noInvalidDate: true })
        .map((date) => date.toISOString());
    case 'date':
      return fc
        .date({ min: new Date(0), max: new Date('2100-01-01'), noInvalidDate: true })
        .map((date) => date.toISOString().slice(0, 10));
    case 'email':
      return fc.tuple(fc.stringMatching(/^[a-z0-9]{1,12}$/)).map(([name]) => `${name}@example.test`);
    case 'url':
      return fc.webUrl({ withQueryParameters: true });
    case 'base64':
      return fc.uint8Array({ maxLength: 40 }).map((bytes) => Buffer.from(bytes).toString('base64'));
  }
  const pattern = patterns.find(({ source }) => !/\(\?<?[=!]|\\p/.test(source));
  if (pattern) {
    const fitting = fc.stringMatching(new RegExp(pattern.source));
    return hasRule ? fc.oneof(SAMPLES, fitting) : fitting;
  }
  if (hasRule || patterns.length > 0) return fc.oneof(SAMPLES, TEXT);
  const length = { minLength: minimum, maxLength: Math.min(maximum ?? Infinity, minimum + 30) };
  return minimum > 1 ? fc.string(length) : TEXT;
}
