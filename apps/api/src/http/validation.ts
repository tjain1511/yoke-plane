import type { z } from 'zod';
import { ApiError } from './errors.ts';

/** Turns request data into a typed value, or fails with the fields that are wrong. */
export function parse<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const fields = result.error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
  throw new ApiError('validation_failed', 'the request is not valid', { details: { fields } });
}
