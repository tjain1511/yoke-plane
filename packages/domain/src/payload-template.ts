import { err, ok, type Result } from './result.ts';

/** Longest text one value may put into a message. The rest is cut. */
export const MAX_VALUE_CHARS = 10_000;
/** The same limit as for a message that a person writes. */
export const MAX_RENDERED_CHARS = 100_000;
const MAX_KEY_CHARS = 200;
const EXCERPT_CHARS = 2_000;

const PLACEHOLDER = /\{\{\s*([\w$-]+(?:\.[\w$-]+)*)\s*\}\}/g;

/** A value of the payload by its path. Only what the payload itself holds, never inherited names. */
export function valueAt(payload: unknown, path: string): unknown {
  let value = payload;
  for (const name of path.split('.')) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, name)) return undefined;
    value = (value as Record<string, unknown>)[name];
  }
  return value;
}

const asText = (value: unknown): string =>
  value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value);

/** What is between double braces and is no path. Null when the template is fine. */
export function templateProblem(template: string): string | null {
  const rest = template.replace(PLACEHOLDER, '');
  return /\{\{|\}\}/.test(rest)
    ? 'only {{path.to.value}} is supported: no sections, helpers or expressions'
    : null;
}

/**
 * Fills a template from a payload. Values are inserted as text, once: braces in the payload mean
 * nothing, and nothing is evaluated. A missing value becomes nothing.
 */
export function renderTemplate(template: string, payload: unknown): Result<string, 'empty' | 'too_long'> {
  let length = 0;
  const text = template.replace(PLACEHOLDER, (_match, path: string) => {
    // Once it is too long, the result is thrown away.
    if (length > MAX_RENDERED_CHARS) return '';
    const value = asText(valueAt(payload, path)).slice(0, MAX_VALUE_CHARS);
    length += value.length;
    return value;
  });
  if (length > MAX_RENDERED_CHARS || text.length > MAX_RENDERED_CHARS) return err('too_long');
  return text.trim() === '' ? err('empty') : ok(text);
}

/** The key that a delivery is sorted by: a short text or a number. Null when the payload has none. */
export function conversationKey(payload: unknown, path: string): string | null {
  const value = valueAt(payload, path);
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const key = String(value);
  return key === '' || key.length > MAX_KEY_CHARS ? null : key;
}

const SECRET_NAME =
  /pass(?:word|wd|phrase)|secret|token|credential|authorization|api[-_]?key|private[-_]?key|cookie|signature/i;
const SECRET_VALUE =
  /\b(?:bearer|basic)\s+[\w+/=.~-]{8,}|\b(?:sk|pk|rk|yk|gh[pousr]|github_pat|xox[abprs]|glpat|whsec)[-_][\w-]{8,}|\bAKIA[A-Z0-9]{12,}|\beyJ[\w-]+\.[\w-]+\.[\w-]*|:\/\/[^\s/@]+@/gi;

/** The start of a payload for people to look at, without what looks like a credential. Best effort. */
export function payloadExcerpt(payload: unknown): string {
  const text = JSON.stringify(payload, (name, value: unknown) =>
    name !== '' && SECRET_NAME.test(name) && value !== null
      ? '[redacted]'
      : typeof value === 'string'
        ? value.slice(0, EXCERPT_CHARS).replace(SECRET_VALUE, '[redacted]')
        : value,
  );
  return text.slice(0, EXCERPT_CHARS);
}
