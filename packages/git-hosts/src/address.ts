/** What somebody typed or pasted to name a repository, and what in it they were looking at. */
export interface RepositoryAddress {
  fullName: string;
  /**
   * `path`: a branch or tag, with maybe the path of a file after it, which only the branches of the
   * repository can tell apart. `pull`: the number of a pull request.
   */
  at:
    | { kind: 'path'; path: string }
    | { kind: 'commit'; commit: string }
    | { kind: 'pull'; number: number }
    | null;
}

interface Place {
  webUrl: string;
  isRepositoryName: (name: string) => boolean;
  /** Splits the path of a page into the name of the repository and what comes after it. */
  split: (path: string) => { fullName: string; rest: string[] } | undefined;
}

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/**
 * Reads an address in any of the forms that people have at hand: `owner/name`, the address of the page or
 * of anything in it, what git clones over HTTPS or SSH, and the whole command. Undefined for another host,
 * and for an address with a password in it, which has to stay out of the platform.
 */
export function parseRepositoryAddress(text: string, place: Place): RepositoryAddress | undefined {
  const { isRepositoryName, split } = place;
  const { host, hostname, pathname } = new URL(place.webUrl);
  const prefix = pathname === '/' ? '' : pathname.replace(/\/+$/, '');
  const asked = text
    .trim()
    .replace(/^(?:git|gh repo|glab repo)\s+clone\s+/i, '')
    .replace(/^(["'<])(.*)["'>]$/, '$2')
    .trim();
  if (asked === '' || /\s/.test(asked)) return undefined;

  const plain = (name: string): RepositoryAddress | undefined => {
    const fullName = name.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    return isRepositoryName(fullName) ? { fullName, at: null } : undefined;
  };
  // git@host:owner/name.git, which is not a URL.
  const scp = /^(?:[A-Za-z0-9_-]+@)?([A-Za-z0-9.-]+):(?!\/\/)(?!\d+\/)(.+)$/.exec(asked);
  if (scp) return scp[1]?.toLowerCase() === hostname ? plain(scp[2] ?? '') : undefined;

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(asked)
    ? asked
    : [host, `www.${host}`].some((at) => asked.toLowerCase().startsWith(`${at}/`))
      ? `https://${asked}`
      : undefined;
  if (withScheme === undefined) return plain(asked);
  if (!URL.canParse(withScheme)) return undefined;
  const url = new URL(withScheme);
  if (url.password !== '') return undefined;
  if (url.protocol === 'ssh:' || url.protocol === 'git+ssh:') {
    return url.hostname === hostname ? plain(url.pathname) : undefined;
  }
  // A user name there is often a token.
  if (!['http:', 'https:'].includes(url.protocol) || url.username !== '') return undefined;
  if (url.host.replace(/^www\./, '') !== host) return undefined;
  if (prefix !== '' && !url.pathname.startsWith(`${prefix}/`)) return undefined;

  let path: string;
  try {
    path = decodeURIComponent(url.pathname.slice(prefix.length));
  } catch {
    return undefined;
  }
  const found = split(path.replace(/^\/+|\/+$/g, ''));
  if (!found) return undefined;
  const fullName = found.fullName.replace(/\.git$/i, '');
  if (!isRepositoryName(fullName)) return undefined;
  const [kind = '', ...after] = found.rest;
  const rest = after.filter((part) => part !== '').join('/');
  if (['tree', 'blob', 'commits', 'raw', 'blame', 'edit'].includes(kind) && rest !== '') {
    return {
      fullName,
      at: COMMIT.test(after[0] ?? '')
        ? { kind: 'commit', commit: after[0] ?? '' }
        : { kind: 'path', path: rest },
    };
  }
  if (kind === 'commit' && COMMIT.test(after[0] ?? '')) {
    return { fullName, at: { kind: 'commit', commit: after[0] ?? '' } };
  }
  if (['pull', 'merge_requests'].includes(kind) && /^\d{1,9}$/.test(after[0] ?? '')) {
    return { fullName, at: { kind: 'pull', number: Number(after[0]) } };
  }
  // Any other page of it, such as its issues.
  return { fullName, at: null };
}
