/** Keys as X11 calls them, which is how a VNC server wants them. */
export const KEYSYMS = {
  Ctrl: [0xffe3, 'ControlLeft'],
  Alt: [0xffe9, 'AltLeft'],
  Shift: [0xffe1, 'ShiftLeft'],
  Esc: [0xff1b, 'Escape'],
  Tab: [0xff09, 'Tab'],
  Enter: [0xff0d, 'Enter'],
  Backspace: [0xff08, 'Backspace'],
  Delete: [0xffff, 'Delete'],
  Left: [0xff51, 'ArrowLeft'],
  Up: [0xff52, 'ArrowUp'],
  Right: [0xff53, 'ArrowRight'],
  Down: [0xff54, 'ArrowDown'],
  T: [0x74, 'KeyT'],
  W: [0x77, 'KeyW'],
} as const satisfies Record<string, readonly [number, string]>;
export type DesktopKey = keyof typeof KEYSYMS;
export type Modifier = 'Ctrl' | 'Alt' | 'Shift';

/** The key of a character: Latin-1 is itself, and everything else has a place of its own. */
export function keysymOf(character: string): number {
  const code = character.codePointAt(0) ?? 0;
  if (character === '\n') return KEYSYMS.Enter[0];
  if (character === '\t') return KEYSYMS.Tab[0];
  return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) ? code : 0x01000000 | code;
}
