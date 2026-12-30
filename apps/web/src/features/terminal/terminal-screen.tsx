import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { useTheme } from '@yoke/ui';
import { type Ref, useEffect, useImperativeHandle, useRef } from 'react';
import { PredictionLayer } from './prediction-layer.ts';
import type { TerminalPreferences } from './terminal-preferences.ts';
import { searchColours, terminalTheme } from './terminal-theme.ts';

/** Keys that the keyboard of a phone does not have. */
export type ScreenKey = 'Esc' | 'Tab' | 'Ctrl+C' | 'Up' | 'Down' | 'Left' | 'Right';

const CONTROL_KEYS = { Esc: '\x1b', Tab: '\t', 'Ctrl+C': '\x03' };
const ARROWS = { Up: 'A', Down: 'B', Right: 'C', Left: 'D' };
/** Programs draw their whole screen anew for each size. */
const SETTLED_MS = 100;

/** What a terminal sends for it. Full-screen programs ask for another kind of arrow. */
export function sequenceOf(key: ScreenKey, applicationCursorKeys: boolean): string {
  if (key === 'Esc' || key === 'Tab' || key === 'Ctrl+C') return CONTROL_KEYS[key];
  return `\x1b${applicationCursorKeys ? 'O' : '['}${ARROWS[key]}`;
}

/** What Ctrl makes of a key, if anything. */
export const withControl = (text: string): string =>
  /^[a-z@[\\\]^_]$/i.test(text) ? String.fromCharCode(text.toUpperCase().charCodeAt(0) & 0x1f) : text;

export interface Matches {
  /** From 1. 0 when it is not known which one is shown. */
  shown: number;
  count: number;
}

export interface ScreenHandle {
  /** `drawn` is called when it is on the screen. */
  write: (data: Uint8Array, drawn: () => void) => void;
  focus: () => void;
  press: (key: ScreenKey) => void;
  /** The next key goes with Ctrl. */
  holdControl: (held: boolean) => void;
  copy: () => void;
  paste: () => void;
  /** Forgets everything but the line with the cursor. */
  clear: () => void;
  /** Empties the screen for the next shell. */
  reset: () => void;
  search: (text: string, direction: 'typed' | 'next' | 'previous') => void;
  endSearch: () => void;
  /** So long takes a key to the machine and back. */
  measured: (ms: number) => void;
  /** There is no connection for now. */
  stall: (stalled: boolean) => void;
}

interface TerminalScreenProps {
  ref: Ref<ScreenHandle>;
  preferences: TerminalPreferences;
  /** It can take output now. */
  onReady: () => void;
  onType: (text: string) => void;
  onResize: (size: { cols: number; rows: number }) => void;
  /** The key that leaves the terminal was pressed. */
  onLeave: () => void;
  onSearch: () => void;
  onMatches: (matches: Matches) => void;
  onControlUsed: () => void;
}

/** What a program prints is not to be trusted. */
function follow(_event: MouseEvent, address: string): void {
  if (/^https?:\/\//i.test(address)) window.open(address, '_blank', 'noopener,noreferrer');
}

/** Draws with the graphics card, which is several times faster. Without one the emulator uses the page. */
async function accelerate(terminal: Terminal, isGone: () => boolean): Promise<void> {
  const { WebglAddon } = await import('@xterm/addon-webgl');
  if (isGone()) return;
  const addon = new WebglAddon();
  // Browsers take it away from pages in the background, for example.
  addon.onContextLoss(() => {
    addon.dispose();
  });
  try {
    terminal.loadAddon(addon);
  } catch {
    addon.dispose();
  }
}

const isMac = () => /mac|iphone|ipad/i.test(navigator.userAgent);

/** The emulator itself. Loaded on demand, because most visits to a session never open it. */
export default function TerminalScreen({ ref, preferences, ...handlers }: TerminalScreenProps) {
  const { resolvedTheme } = useTheme();
  const place = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal>(null);
  const layer = useRef<PredictionLayer>(null);
  const finder = useRef<SearchAddon>(null);
  const refit = useRef<() => void>(null);
  const control = useRef(false);
  const latest = useRef({ ...handlers, preferences });
  useEffect(() => {
    latest.current = { ...handlers, preferences };
  });

  useEffect(() => {
    const element = place.current;
    if (!element) return;
    let gone = false;
    const screen = new Terminal({
      // For the marks of the search.
      allowProposedApi: true,
      cursorBlink: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      fontFamily: getComputedStyle(element).fontFamily,
      fontSize: latest.current.preferences.fontSize ?? parseFloat(getComputedStyle(element).fontSize),
      linkHandler: { activate: follow },
      macOptionClickForcesSelection: true,
      // Programs choose colours for a screen they do not know.
      minimumContrastRatio: 4.5,
      screenReaderMode: latest.current.preferences.screenReader,
      scrollback: 10_000,
      theme: terminalTheme(),
    });
    terminal.current = screen;
    const fit = new FitAddon();
    screen.loadAddon(fit);
    screen.loadAddon(new WebLinksAddon(follow));
    const search = new SearchAddon();
    finder.current = search;
    screen.loadAddon(search);
    search.onDidChangeResults(({ resultIndex, resultCount }) => {
      latest.current.onMatches({ shown: resultIndex + 1, count: resultCount });
    });
    const predictions = new PredictionLayer(screen, latest.current.preferences.prediction);
    layer.current = predictions;

    screen.onData((typed) => {
      const text = control.current ? withControl(typed) : typed;
      if (control.current) {
        control.current = false;
        latest.current.onControlUsed();
      }
      // First on its way, then on the screen.
      latest.current.onType(text);
      predictions.type(text);
    });
    let settled: ReturnType<typeof setTimeout> | undefined;
    screen.onResize((size) => {
      clearTimeout(settled);
      settled = setTimeout(() => {
        latest.current.onResize(size);
      }, SETTLED_MS);
    });
    screen.attachCustomKeyEventHandler((event) => {
      const pressed = event.type === 'keydown';
      const take = (action: () => void) => {
        event.preventDefault();
        if (pressed) action();
        return false;
      };
      if (event.key === 'F6') return take(latest.current.onLeave);
      // Ctrl with a letter belongs to the shell. The browser itself does the pasting.
      const withShift = event.ctrlKey && event.shiftKey;
      const withCommand = isMac() && event.metaKey && !event.ctrlKey && !event.altKey;
      if (withShift && event.code === 'KeyV') return false;
      if (withShift && event.code === 'KeyC') return take(copy);
      if ((withShift || withCommand) && event.code === 'KeyF') return take(latest.current.onSearch);
      if (withCommand && event.code === 'KeyK') return take(clear);
      return true;
    });
    const copy = () => {
      if (screen.hasSelection()) void navigator.clipboard.writeText(screen.getSelection());
    };
    const clear = () => {
      screen.clear();
      predictions.reset();
    };
    const selected = () => {
      if (latest.current.preferences.copyOnSelect) copy();
    };
    element.addEventListener('mouseup', selected);

    screen.open(element);
    predictions.attach();
    void accelerate(screen, () => gone).catch(() => undefined);
    fit.fit();
    latest.current.onResize({ cols: screen.cols, rows: screen.rows });
    screen.focus();
    // Not for one that React takes away again at once, as it does in development.
    queueMicrotask(() => {
      if (!gone) latest.current.onReady();
    });
    let frame = 0;
    const observer = new ResizeObserver(() => {
      refit.current?.();
    });
    refit.current = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        fit.fit();
      });
    };
    observer.observe(element);
    return () => {
      gone = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(settled);
      element.removeEventListener('mouseup', selected);
      predictions.dispose();
      screen.dispose();
      terminal.current = null;
    };
  }, []);

  // After the provider changed the attribute that the tokens depend on.
  useEffect(() => {
    if (terminal.current) terminal.current.options.theme = terminalTheme();
  }, [resolvedTheme]);

  useEffect(() => {
    const [screen, element] = [terminal.current, place.current];
    if (!screen || !element) return;
    screen.options.fontSize = preferences.fontSize ?? parseFloat(getComputedStyle(element).fontSize);
    refit.current?.();
  }, [preferences.fontSize]);
  useEffect(() => {
    if (terminal.current) terminal.current.options.screenReaderMode = preferences.screenReader;
  }, [preferences.screenReader]);
  useEffect(() => {
    if (layer.current) layer.current.mode = preferences.prediction;
  }, [preferences.prediction]);

  useImperativeHandle(
    ref,
    () => ({
      write: (data, drawn) =>
        terminal.current?.write(data, () => {
          layer.current?.observe();
          drawn();
        }),
      focus: () => terminal.current?.focus(),
      press: (key) => {
        const screen = terminal.current;
        screen?.input(sequenceOf(key, screen.modes.applicationCursorKeysMode));
      },
      holdControl: (held) => {
        control.current = held;
      },
      copy: () => {
        const text = terminal.current?.getSelection() ?? '';
        if (text !== '') void navigator.clipboard.writeText(text);
      },
      paste: () => {
        // Refused by the person or the browser: the keys for it still work.
        navigator.clipboard.readText().then(
          (text) => terminal.current?.paste(text),
          () => undefined,
        );
      },
      clear: () => {
        terminal.current?.clear();
        layer.current?.reset();
      },
      reset: () => {
        terminal.current?.reset();
        layer.current?.reset();
      },
      search: (text, direction) => {
        const options = { decorations: searchColours(), incremental: direction === 'typed' };
        if (direction === 'next') finder.current?.findNext(text, options);
        else finder.current?.findPrevious(text, options);
      },
      endSearch: () => {
        finder.current?.clearDecorations();
        terminal.current?.clearSelection();
      },
      measured: (ms) => layer.current?.measured(ms),
      stall: (stalled) => {
        if (layer.current) layer.current.stalled = stalled;
      },
    }),
    [],
  );
  return (
    <div ref={place} className="size-full overflow-hidden font-mono text-sm [font-variant-ligatures:none]" />
  );
}
