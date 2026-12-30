import { randomBytes } from 'node:crypto';
import { uuidv7 } from '@yoke/domain';

export const newId = (): string => uuidv7(Date.now(), randomBytes);

/** Replaces what PostgreSQL cannot store: NUL, and half of a surrogate pair cut by streaming. */
export const storableText = (text: string): string =>
  text.replaceAll('\0', '\uFFFD').replace(/\p{Surrogate}/gu, '\uFFFD');

/** Text for a jsonb column. */
export const toJson = (value: unknown): string =>
  JSON.stringify(value ?? null, (_key, item: unknown) =>
    typeof item === 'string' ? storableText(item) : item,
  );

export const isoOrNull = (date: Date | null): string | null => date?.toISOString() ?? null;
