import { WorkspacePath, type WorkspaceOverview } from '@yoke/contracts';
import { joined, nameOf } from './paths.ts';

/** What an agent wrote as the target of a link, when that is a place on its machine and not on the web. */
export interface FileLink {
  /** Absolute, or from somewhere in the workspace on. */
  path: string;
  /** Null: none was named. */
  line: number | null;
}

/** The folder at the top of the workspace whose files are kept (ADR 0037). */
const OUTPUTS = 'outputs';
export const isInOutputs = (path: string) => path.startsWith(`${OUTPUTS}/`);

const SCHEME = /^[a-z][a-z\d+.-]*:/i;
/** A name and a line, as in `app.ts:12`, which looks like an address with a scheme. */
const NAME_AND_LINE = /^(?!(?:mailto|tel|sms):)[^/:?#]+:\d+(?:[:-]\d+)?(?:#.*)?$/i;
/** What an agent started, as in `localhost:3000`. */
const HOST_AND_PORT = /^(?:localhost|\d+(?:\.\d+){3}):\d/i;
const LINE_AFTER_PATH = /^(.+?):(\d+)(?:[:-]\d+)?$/;
const LINE_IN_FRAGMENT = /^L(\d+)/i;
/** `C:\notes.md` and `\\server\notes.md`. No machine of a session has such paths. */
const WINDOWS = /^\/?[a-z]:[\\/]|^\\/i;

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    // A percent sign that stands for itself.
    return text;
  }
}

const lineOf = (digits: string | undefined) => {
  const line = Number(digits ?? 0);
  return Number.isSafeInteger(line) && line > 0 ? line : null;
};

/** Null for what is no path: an address of the web or of another program, or a place on the same page. */
export function parseFileLink(target: string): FileLink | null {
  let rest = target.trim();
  if (/^file:/i.test(rest)) {
    const local = /^file:(?:\/\/(?:localhost)?)?(\/(?!\/).*)$/i.exec(rest)?.[1];
    if (local === undefined) return null;
    rest = local;
  } else if (
    rest.startsWith('//') ||
    HOST_AND_PORT.test(rest) ||
    (SCHEME.test(rest) && !NAME_AND_LINE.test(rest))
  ) {
    return null;
  }
  const [encoded = '', ...fragments] = rest.split('#');
  const whole = decoded(encoded);
  if (whole === '' || whole.includes('\0') || WINDOWS.test(whole)) return null;
  const [, before, digits] = LINE_AFTER_PATH.exec(whole) ?? [];
  const inFragment = LINE_IN_FRAGMENT.exec(fragments.join('#'))?.[1];
  return { path: before ?? whole, line: lineOf(digits ?? inFragment) };
}

/** Without `.`, `..` and empty parts. Null when it leads out of where it starts. */
function normalized(path: string): string | null {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.pop() === undefined) return null;
  }
  return parts.join('/');
}

/** Where a link can lead, from the workspace on and the likeliest first. None: out of the workspace. */
export function placesOf(
  { path }: FileLink,
  overview: Pick<WorkspaceOverview, 'directory' | 'repositories'>,
  /** Where the text with the link is, for a file that names its neighbours. Null: in the conversation. */
  from: string | null = null,
): string[] {
  const found = path.startsWith('/')
    ? [within(path, overview.directory)]
    : path.startsWith('~')
      ? []
      : relative(path, overview.repositories, from);
  const inside = found.filter((place) => place !== null && WorkspacePath.safeParse(place).success);
  return [...new Set(inside as string[])];
}

function within(path: string, directory: string): string | null {
  const [place, top] = [normalized(path), normalized(directory)];
  if (place === null || top === null) return null;
  if (place === top || top === '') return place === top ? '' : place;
  return place.startsWith(`${top}/`) ? place.slice(top.length + 1) : null;
}

function relative(
  path: string,
  repositories: WorkspaceOverview['repositories'],
  from: string | null,
): (string | null)[] {
  const top = normalized(path);
  // An agent works in its repository when it has one, and above them when there are several.
  const inRepositories = repositories.map((one) => normalized(joined(one.path, path)));
  const namesPlace =
    top !== null &&
    (top === OUTPUTS ||
      isInOutputs(top) ||
      repositories.some((one) => top === one.path || top.startsWith(`${one.path}/`)));
  const places = namesPlace ? [top, ...inRepositories] : [...inRepositories, top];
  return from === null ? places : [normalized(joined(from, path)), ...places];
}

/**
 * The kept file that an absolute path of an earlier machine meant. The next machine of a session can have
 * its workspace elsewhere, and the outputs are still there.
 */
export const keptAt = <Kept extends { path: string }>({ path }: FileLink, kept: readonly Kept[]) =>
  path.startsWith('/') && !path.split('/').includes('..')
    ? kept.find((one) => isInOutputs(one.path) && path.endsWith(`/${one.path}`))
    : undefined;

/** What a button for it is called. Starts with the text that is on the screen, for those who say it. */
export function fileLinkName({ path, line }: FileLink, text: string): string {
  const name = nameOf(path.replace(/\/+$/, '')) || path;
  const what = `${name}${line === null ? '' : ` at line ${String(line)}`} in the workspace`;
  const shown = text.trim();
  return shown === '' || shown === name ? `Open ${what}` : `${shown}: open ${what}`;
}
