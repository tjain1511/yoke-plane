import type { ISearchDecorationOptions } from '@xterm/addon-search';
import type { ITheme } from '@xterm/xterm';

function tokens(): (name: string) => string {
  const styles = getComputedStyle(document.documentElement);
  return (name) => styles.getPropertyValue(`--${name}`).trim();
}

const COLOURS = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan'] as const;
/** The status colours do for the rest. */
const STATUS = { red: 'destructive', green: 'success', yellow: 'warning', blue: 'info' };

/** The colours of a terminal, all from the design tokens that show now. */
export function terminalTheme(): ITheme {
  const token = tokens();
  const [background, foreground, muted] = [
    token('background'),
    token('foreground'),
    token('muted-foreground'),
  ];
  const colours = Object.fromEntries(
    COLOURS.flatMap((name) => {
      const usual = name in STATUS ? STATUS[name as keyof typeof STATUS] : `terminal-${name}`;
      const bright = `bright${name.charAt(0).toUpperCase()}${name.slice(1)}`;
      return [
        [name, token(usual)],
        [bright, token(`terminal-bright-${name}`)],
      ];
    }),
  ) as ITheme;
  return {
    ...colours,
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: foreground,
    selectionForeground: background,
    selectionInactiveBackground: muted,
    // Names from a time of black screens. Here they are what can be read on this background.
    black: muted,
    white: foreground,
    brightBlack: muted,
    brightWhite: foreground,
  };
}

/** The marks of the search. That part of the emulator only knows colours as #rrggbb. */
export function searchColours(): ISearchDecorationOptions {
  const token = tokens();
  const [mark, shown] = [hex(token('terminal-match')), hex(token('terminal-match-shown'))];
  return {
    matchBackground: mark,
    matchOverviewRuler: mark,
    activeMatchBackground: shown,
    activeMatchColorOverviewRuler: shown,
  };
}

function hex(colour: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return '#808080';
  context.fillStyle = colour;
  context.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
  return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}
