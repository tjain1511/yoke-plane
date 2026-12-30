import type { Readable } from 'node:stream';

export type JsonObject = Record<string, unknown>;

/** Longer lines are dropped, so a runaway line cannot fill the memory. */
const MAX_LINE_CHARS = 8 * 1024 * 1024;

/** Yields each line that is a JSON object. Everything else a CLI prints is skipped. */
export async function* readJsonLines(
  stream: Readable,
  maxLineChars = MAX_LINE_CHARS,
): AsyncGenerator<JsonObject> {
  stream.setEncoding('utf8');
  let buffer = '';
  let skipping = false;
  for await (const chunk of stream) {
    const lines = (buffer + (chunk as string)).split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const value = skipping ? undefined : parseObject(line);
      skipping = false;
      if (value) yield value;
    }
    if (buffer.length > maxLineChars) {
      buffer = '';
      skipping = true;
    }
  }
  const last = skipping ? undefined : parseObject(buffer);
  if (last) yield last;
}

export function parseObject(text: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as JsonObject)
      : undefined;
  } catch {
    return undefined;
  }
}
