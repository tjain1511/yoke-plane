/**
 * A preview of what the API does with a payload. This app may not import `packages/domain`, so the
 * rules of `payload-template.ts` there are repeated here; the API's own result is what counts.
 */
export const MAX_VALUE_CHARS = 10_000;
export const MAX_MESSAGE_CHARS = 100_000;
const MAX_KEY_CHARS = 200;
const PLACEHOLDER = /\{\{\s*([\w$-]+(?:\.[\w$-]+)*)\s*\}\}/g;

function valueAt(payload: unknown, path: string): unknown {
  let value = payload;
  for (const name of path.split('.')) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, name)) return undefined;
    value = (value as Record<string, unknown>)[name];
  }
  return value;
}

export function templateProblem(template: string): string | null {
  return /\{\{|\}\}/.test(template.replace(PLACEHOLDER, ''))
    ? 'Only {{path.to.value}} works between braces: no conditions, loops or functions.'
    : null;
}

export type Sample = { ok: true; payload: object } | { ok: false; problem: string };

export function readSample(text: string): Sample {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'This is not valid JSON.' };
  }
  return typeof payload === 'object' && payload !== null
    ? { ok: true, payload }
    : { ok: false, problem: 'A payload is a JSON object or a list.' };
}

export interface Preview {
  message: string;
  /** Paths of the template without a value in the sample. They become nothing. */
  missing: string[];
  /** Paths whose value is cut. */
  shortened: string[];
  /** Why the API would refuse the delivery, or null. */
  problem: string | null;
}

export function previewMessage(template: string, payload: object): Preview {
  const missing = new Set<string>();
  const shortened = new Set<string>();
  const message = template.replace(PLACEHOLDER, (_match, path: string) => {
    const value = valueAt(payload, path);
    if (value === undefined || value === null) {
      missing.add(path);
      return '';
    }
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text.length > MAX_VALUE_CHARS) shortened.add(path);
    return text.slice(0, MAX_VALUE_CHARS);
  });
  const problem =
    message.trim() === ''
      ? 'The message would be empty, so the delivery would be refused.'
      : message.length > MAX_MESSAGE_CHARS
        ? 'The message would be too long, so the delivery would be refused.'
        : null;
  return { message, missing: [...missing], shortened: [...shortened], problem };
}

/** The value that deliveries of one conversation share. Null when the sample has none to use. */
export function conversationKey(payload: object, path: string): string | null {
  const value = valueAt(payload, path);
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const key = String(value);
  return key === '' || key.length > MAX_KEY_CHARS ? null : key;
}
