import { randomBytes } from 'node:crypto';
import { uuidv7 } from '@yoke/domain';

export const newId = (): string => uuidv7(Date.now(), randomBytes);

/** Replaces what PostgreSQL cannot store: NUL, and half of a surrogate pair cut by streaming. */
export const storableText = (text: string): string =>
  text.replaceAll('\0', '\uFFFD').replace(/\p{Surrogate}/gu, '\uFFFD');

/** Text for a jsonb column. */
export const toJson = (value: unknown): string =>
  JSON.stringify(value ?? null, (_key, item: unknown) => {
    if (typeof item === 'string') return storableText(item);
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).map(([key, inside]) => [storableText(key), inside]));
  });

export const isoOrNull = (date: Date | null): string | null => date?.toISOString() ?? null;
