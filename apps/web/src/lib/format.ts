const UNITS = [
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
  ['second', 1],
] as const;

/** The largest unit that divides the value: "15 minutes", "7 days", "90 seconds". */
export function formatDuration(seconds: number): string {
  const [unit, size] = UNITS.find(([, size]) => seconds >= size && seconds % size === 0) ?? ['second', 1];
  const count = seconds / size;
  return `${String(count)} ${unit}${count === 1 ? '' : 's'}`;
}

const MEGABYTE = 1024 * 1024;
const amount = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
export const formatBytes = (bytes: number) =>
  bytes < MEGABYTE
    ? `${amount.format(Math.max(bytes / 1024, 0.1))} KB`
    : `${amount.format(bytes / MEGABYTE)} MB`;

const dateTime = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
export const formatDateTime = (value: string) => dateTime.format(new Date(value));

const time = new Intl.DateTimeFormat('en', { timeStyle: 'short' });
export const formatTime = (value: string) => time.format(new Date(value));

/** Enough of an ID to tell two apart in a table. The end, because UUIDv7 values start with the time. */
export const shortId = (id: string) => id.slice(-8);

/** Messages of the API and the gateway are clauses, so that they can stand inside a sentence too. */
export const sentence = (text: string) =>
  text === '' ? '' : `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`;
