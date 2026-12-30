/** Narrower than the widths that pages have an extra column for. */
const DEFAULT_WIDTH = 1024;
const REM = 16;

let dark = false;
let width = DEFAULT_WIDTH;
const listeners = new Set<() => void>();

const matches = (query: string): boolean => {
  if (query === '(prefers-color-scheme: dark)') return dark;
  const least = /^\(min-width: ([\d.]+)rem\)$/.exec(query)?.[1];
  return least !== undefined && width >= Number(least) * REM;
};

const fakeMatchMedia = (query: string) => ({
  media: query,
  get matches() {
    return matches(query);
  },
  addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
  removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
});

const notify = () => {
  for (const listener of listeners) listener();
};

/** Pretends the operating system switched between light and dark. Wrap in `act`. */
export function setSystemDark(value: boolean) {
  dark = value;
  notify();
}

/** Pretends the window has this width in pixels, for `(min-width: …rem)`. Wrap in `act` once rendered. */
export function setWindowWidth(value: number) {
  width = value;
  notify();
}

export function resetSystemTheme() {
  dark = false;
  width = DEFAULT_WIDTH;
  listeners.clear();
  Object.defineProperty(window, 'matchMedia', { value: fakeMatchMedia, configurable: true });
}
