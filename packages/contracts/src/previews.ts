import { z } from 'zod';
import { Id, Timestamp } from './common.ts';
import { GitCommit } from './git.ts';
import type { PreviewNetwork } from './preview-network.ts';
import { WorkspacePath } from './workspace.ts';

/**
 * Showing HTML that an agent wrote (ADR 0048). Nobody trusts it: it runs with an origin of its own that
 * matches nothing, and reaches neither the product nor anything that belongs to the person who looks.
 */

/** A file of the machine, or one that the control plane has kept. */
export const PreviewTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('artifact'), artifactId: Id }),
  z.strictObject({
    kind: z.literal('file'),
    path: WorkspacePath.min(1),
    commit: GitCommit.nullable().default(null),
  }),
]);
export type PreviewTarget = z.infer<typeof PreviewTarget>;

/** Where one person can see one page, for some minutes. */
export const Preview = z.object({
  /** Null: this installation has no address for pages, so the browser gets the text and shows it itself. */
  url: z.string().nullable(),
  expiresAt: Timestamp,
});
export type Preview = z.infer<typeof Preview>;

/** The same as a link that leads there, for a tab of its own. */
export const OpenPreviewQuery = z.union([
  z.object({ artifactId: Id }).transform(({ artifactId }) => ({ kind: 'artifact' as const, artifactId })),
  z
    .object({ path: WorkspacePath.min(1), commit: GitCommit.optional() })
    .transform(({ path, commit = null }) => ({ kind: 'file' as const, path, commit })),
]);

// ---------------------------------------------------------------- The rules for a page

/** What the frame around a page allows. Never `allow-same-origin`, nor leading the product elsewhere. */
export const PREVIEW_SANDBOX = 'allow-scripts allow-forms allow-popups allow-downloads';

/** Hosts of public packages that pages usually take their libraries from. */
const SCRIPT_HOSTS = ['https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://unpkg.com'];

interface PolicyInput {
  network: PreviewNetwork;
  /** The address of the folder that the page is in, with a slash at the end. Null: it has none. */
  folder: string | null;
}

/** The Content-Security-Policy of a page, as far as a page can say it about itself. */
export function previewPolicy({ network, folder }: PolicyInput): string {
  const own = folder === null ? [] : [folder];
  const outside = network === 'closed' ? [] : ['https:'];
  const rules: Record<string, readonly string[]> = {
    'default-src': [],
    'script-src': ["'unsafe-inline'", ...own, ...(network === 'closed' ? [] : SCRIPT_HOSTS)],
    'style-src': ["'unsafe-inline'", ...own, ...outside],
    'img-src': ['data:', 'blob:', ...own, ...outside],
    'media-src': ['data:', 'blob:', ...own, ...outside],
    'font-src': ['data:', ...own, ...outside],
    'connect-src': network === 'open' ? [...own, 'https:'] : [],
    'base-uri': [],
    'form-action': [],
  };
  return Object.entries(rules)
    .map(([name, sources]) => `${name} ${sources.length === 0 ? "'none'" : sources.join(' ')}`)
    .join('; ');
}

/** The colours that the product has now. */
export const PreviewTheme = z.enum(['light', 'dark']);
export type PreviewTheme = z.infer<typeof PreviewTheme>;
/** The only thing that a page can ask of the product. */
export const PreviewRequest = z.strictObject({
  yoke: z.literal('copy'),
  text: z.string().min(1).max(1_000_000),
});
export const themeMessage = (theme: PreviewTheme) => ({ yoke: 'theme', theme }) as const;
/** The name of the frame, which the page can read before it draws anything. */
export const frameName = (theme: PreviewTheme) => `yoke-theme:${theme}`;

/**
 * Runs before anything of the page. It takes the colours of the product, lets a click copy text, for which
 * a page without an origin has no right itself, and opens links to elsewhere in a tab of their own.
 */
const BRIDGE = `(() => {
  const root = document.documentElement;
  const paint = (theme) => {
    if (theme !== 'light' && theme !== 'dark') return;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  };
  paint(/^yoke-theme:(\\w+)$/.exec(window.name)?.[1]);
  if (window.parent === window) return;
  addEventListener('message', (event) => {
    if (event.source === window.parent && event.data?.yoke === 'theme') paint(event.data.theme);
  });
  const writeText = async (text) => {
    if (!navigator.userActivation?.isActive) throw new DOMException('Needs a click', 'NotAllowedError');
    window.parent.postMessage({ yoke: 'copy', text: String(text) }, '*');
  };
  try {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  } catch {}
  // A page that a server sent may lead to what is next to it. One without an address has nothing there.
  const own = /^https?:.*?\\/v\\/[^/]+\\//.exec(location.href)?.[0];
  addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link || link.hasAttribute('download')) return;
    const wanted = link.getAttribute('href').trim();
    if (own === undefined && !/^[a-z][a-z0-9+.-]*:/i.test(wanted)) {
      event.preventDefault();
      if (wanted.startsWith('#')) {
        document.getElementById(decodeURIComponent(wanted.slice(1)))?.scrollIntoView();
      }
      return;
    }
    if (!/^https?:$/.test(link.protocol) || (own !== undefined && link.href.startsWith(own))) return;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }, true);
})();`;

/** Comments and white space may stand before it. Anything else means that there is none. */
const DOCTYPE = /^\uFEFF?(?:\s|<!--(?:(?!-->)[\s\S])*-->)*<!doctype[^>]*>/i;

/**
 * The page with the script above as the first thing in it. `policy`: for a page that no server sends, which
 * therefore has to carry its rules itself. Nothing of the page comes before them.
 */
export function preparePage(html: string, { policy = null }: { policy?: string | null } = {}): string {
  const at = DOCTYPE.exec(html)?.[0].length ?? 0;
  const rules =
    policy === null
      ? ''
      : `<meta http-equiv="Content-Security-Policy" content="${policy.replaceAll('"', '&quot;')}">`;
  return `${html.slice(0, at)}${rules}<script>${BRIDGE}</script>${html.slice(at)}`;
}
