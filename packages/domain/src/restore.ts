import type { Attachment, Message, RestoreContext } from '@yoke/contracts';

export type RetainedMessage = Pick<Message, 'role' | 'body' | 'turnId' | 'attachments'>;

/** In characters of messages and summary. Headings and the names of the roles come on top. */
export interface RestoreLimits {
  /** For everything that is given back. */
  budgetChars: number;
  /** The part of it for a summary of what does not fit; at most half is used. 0: no summary. */
  summaryChars: number;
}

export interface RestoreSplit {
  /** The newest messages, oldest first. */
  kept: readonly RetainedMessage[];
  /** Everything before them. */
  omitted: readonly RetainedMessage[];
  /** What the summary of the omitted ones may take. */
  summaryChars: number;
}

/** The names of the tools that turns used, by turn. */
export type ToolNames = ReadonlyMap<string, readonly string[]>;

const LINE_CHARS = 200;
const NAME_CHARS = 60;
const NAMES = 8;

const label = (role: RetainedMessage['role']): string =>
  role === 'user' ? 'User' : role === 'assistant' ? 'Assistant' : 'System';

/** Decides what is given back in full. Only a conversation over the budget gives room to a summary. */
export function splitForRestore(
  messages: readonly RetainedMessage[],
  { budgetChars, summaryChars }: RestoreLimits,
): RestoreSplit {
  if (firstWithin(messages, budgetChars) === 0) return { kept: messages, omitted: [], summaryChars: 0 };
  const reserved = Math.min(summaryChars, Math.floor(budgetChars / 2));
  const first = firstWithin(messages, budgetChars - reserved);
  return { kept: messages.slice(first), omitted: messages.slice(0, first), summaryChars: reserved };
}

/** Where the newest messages that fit begin. */
function firstWithin(messages: readonly RetainedMessage[], limit: number): number {
  let used = 0;
  return (
    messages.findLastIndex((message) => {
      used += withImages(message).length;
      return used > limit;
    }) + 1
  );
}

/**
 * Build the context a harness receives when a session continues on a new machine
 * (ADR 0007, ADR 0019). The agent is told how many older messages were left out, and gets a summary
 * of them, so it does not guess at them.
 */
export function buildRestoreContext(
  { kept, omitted, summaryChars }: RestoreSplit,
  tools: ToolNames = new Map(),
): RestoreContext {
  const header =
    'This conversation is continuing on a new machine. Files, processes and credentials from the ' +
    'previous machine are gone. Earlier messages restored from history' +
    (omitted.length > 0
      ? ` (${String(omitted.length)} older messages were omitted; say so if asked about something not shown)`
      : '') +
    ':';
  const parts = [header];
  const summary = summarizeOmitted(omitted, tools, summaryChars);
  if (summary) {
    parts.push(
      `Summary of the omitted messages, taken from the start of each request. Answers and results are not in it:\n${summary}`,
    );
    if (kept.length > 0) parts.push('The newest messages in full:');
  }
  parts.push(kept.map((m) => `${label(m.role)}: ${withImages(m)}`).join('\n'));
  return { text: parts.join('\n\n'), omittedMessages: omitted.length };
}

/** Images are not given back. The agent is told, so that it does not act as if it could see them. */
function withImages({ body, attachments = [] }: RetainedMessage): string {
  if (attachments.length === 0) return body;
  return `${body}${body === '' ? '' : '\n'}[Sent with ${imageNames(attachments)}, not shown here again]`;
}

/** Names come from people: one with line breaks or brackets in it must not look like something else. */
function imageNames(attachments: readonly Attachment[]): string {
  const names = attachments
    .slice(0, NAMES)
    .map(({ name }) => cut(name.replace(/[\s[\]]+/g, ' ').trim(), NAME_CHARS));
  const more = attachments.length > NAMES ? ` and ${String(attachments.length - NAMES)} more` : '';
  return `${attachments.length === 1 ? 'an image' : 'images'}: ${names.join(', ')}${more}`;
}

/**
 * An extract of at most `limit` characters: the first request at some length, because it says what
 * the conversation is about, then the first line of each later one, with the tools its turn used.
 * When there are too many, the oldest of the later ones go, and their number is said.
 */
export function summarizeOmitted(
  omitted: readonly RetainedMessage[],
  tools: ToolNames,
  limit: number,
): string {
  const [first, ...later] = omitted.filter(({ role }) => role === 'user');
  if (!first || limit <= 0) return '';

  const entries = later.map((message) => `\n- ${firstLine(withImages(message))}${toolLine(message, tools)}`);
  const forLater = entries.reduce((sum, entry) => sum + entry.length, 0);
  const usedByFirst = toolLine(first, tools);
  // A quarter at least, and all that the others leave.
  const forFirst = Math.max(Math.ceil(limit / 4), limit - forLater - usedByFirst.length);
  const start = cut(`First request: ${withImages(first).trim()}`, forFirst);
  const opening = start.length + usedByFirst.length <= limit ? start + usedByFirst : start;

  const missing = (count: number) => `\n(${String(count)} requests after the first are not listed)`;
  if (opening.length + forLater <= limit) return opening + entries.join('');

  let room = limit - opening.length - missing(entries.length).length;
  // The note itself does not fit. The number of omitted messages is said above the summary anyway.
  if (room < 0) return opening;
  const from =
    entries.findLastIndex((entry) => {
      room -= entry.length;
      return room < 0;
    }) + 1;
  return opening + missing(from) + entries.slice(from).join('');
}

const firstLine = (body: string): string =>
  cut(
    body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line !== '') ?? '(empty)',
    LINE_CHARS,
  );

/** On a line of its own, so that it cannot be read as part of the request. */
function toolLine({ turnId }: RetainedMessage, tools: ToolNames): string {
  const names = turnId === null ? [] : (tools.get(turnId) ?? []);
  if (names.length === 0) return '';
  // Names come from the machine: one with line breaks in it must not look like more lines.
  const shown = names.slice(0, NAMES).map((name) => cut(name.replace(/\s+/g, ' '), NAME_CHARS));
  const more = names.length > NAMES ? ` and ${String(names.length - NAMES)} more` : '';
  return `\n  Tools used: ${shown.join(', ')}${more}`;
}

/** At most `limit` characters, with a mark where something is missing. Never half a character pair. */
const cut = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
