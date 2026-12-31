import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';

export type Theme = 'light' | 'dark' | 'system';
export type ResolvedTheme = Exclude<Theme, 'system'>;

/** Also read by the inline script in apps/web/index.html, which applies the theme before first paint. */
export const THEME_STORAGE_KEY = 'yoke-theme';
/** `--background` of each theme, for the bars of the browser. Also in apps/web/index.html. */
export const BROWSER_COLOURS: Record<ResolvedTheme, string> = { light: '#fcfcfc', dark: '#0c0c0c' };
const DARK_QUERY = '(prefers-color-scheme: dark)';

interface ThemeContextValue {
  /** What the user chose. */
  theme: Theme;
  /** What is showing. */
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: Theme) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

// Storage can be blocked by the browser. The choice then lasts for the page view.
let unsavedTheme: Theme = 'system';
const listeners = new Set<() => void>();

function readTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    return unsavedTheme;
  }
}

function writeTheme(theme: Theme) {
  unsavedTheme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Handled by readTheme.
  }
  for (const listener of listeners) listener();
}

function subscribeTheme(listener: () => void) {
  listeners.add(listener);
  // Fires when another tab changes the choice.
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

function subscribeSystem(listener: () => void) {
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener('change', listener);
  return () => {
    query.removeEventListener('change', listener);
  };
}

const readSystemDark = () => window.matchMedia(DARK_QUERY).matches;

export function ThemeProvider({ children }: { children: ReactNode }) {
  const theme = useSyncExternalStore(subscribeTheme, readTheme);
  const systemDark = useSyncExternalStore(subscribeSystem, readSystemDark);
  const resolvedTheme = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  // Before every ordinary effect: a child's effect that reads the colours of the page, as the terminal's
  // does, would run before an ordinary one here and find the last theme.
  useLayoutEffect(() => {
    document.documentElement.dataset['theme'] = resolvedTheme;
    // They follow the system until somebody chooses another theme than the system has.
    for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
      meta.content = BROWSER_COLOURS[resolvedTheme];
    }
  }, [resolvedTheme]);

  const setTheme = useCallback((next: Theme) => {
    writeTheme(next);
  }, []);
  const value = useMemo(() => ({ theme, resolvedTheme, setTheme }), [theme, resolvedTheme, setTheme]);
  return <ThemeContext value={value}>{children}</ThemeContext>;
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error('useTheme must be used inside ThemeProvider');
  return value;
}
