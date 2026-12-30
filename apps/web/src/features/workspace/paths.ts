export const nameOf = (path: string) => path.split('/').at(-1) ?? path;
export const directoryOf = (path: string) => path.split('/').slice(0, -1).join('/');
export const joined = (...parts: string[]) => parts.filter((part) => part !== '').join('/');

/** The directories above a path, the outermost first: `a/b/c` is in `a` and `a/b`. */
export const directoriesAbove = (path: string): string[] =>
  path
    .split('/')
    .slice(0, -1)
    .map((_, index, parts) => parts.slice(0, index + 1).join('/'));

/**
 * What to type into a shell to get to a directory. Null for one that cannot be typed: a character that
 * controls a terminal would end the line, and the rest of the name would run as a command.
 */
export function changeDirectory(directory: string): string | null {
  // eslint-disable-next-line no-control-regex -- That is what it looks for.
  if (/[\u0000-\u001f\u007f-\u009f]/.test(directory)) return null;
  return `cd -- '${directory.replaceAll("'", String.raw`'\''`)}'\r`;
}

/** As it stands in a message. */
export const mentionOf = (path: string) => (path.includes('`') ? path : `\`${path}\``);
