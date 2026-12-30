/**
 * Accepts only a path on this site. Browsers read `//host` and `/\host` as another site and drop
 * tabs and newlines first, so the check is on how a URL parser sees it as well as on its start.
 */
export function isLocalPath(path: string): boolean {
  if (!/^\/(?![/\\])/.test(path) || /[\p{Cc}\\]/u.test(path)) return false;
  const base = 'http://local.invalid';
  return URL.canParse(path, base) && new URL(path, base).origin === base;
}
