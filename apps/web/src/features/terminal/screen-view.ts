import type { Terminal } from '@xterm/xterm';
import type { ScreenView } from './prediction.ts';

/** The parts of the emulator that a view needs. `@xterm/headless` has them, too. */
type Emulator = Pick<Terminal, 'buffer' | 'cols' | 'modes' | 'parser'>;

/** Reads the line with the cursor. */
export function watchScreen(terminal: Emulator): () => ScreenView {
  // The emulator does not tell, so the sequences for it are listened to on their way.
  let cursorHidden = false;
  const setsCursor = (hidden: boolean) => (params: (number | number[])[]) => {
    if (params.includes(25)) cursorHidden = hidden;
    return false;
  };
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'l' }, setsCursor(true));
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, setsCursor(false));
  terminal.parser.registerEscHandler({ final: 'c' }, () => {
    cursorHidden = false;
    return false;
  });

  return () => {
    const { active } = terminal.buffer;
    const line = active.baseY + active.cursorY;
    const row = active.getLine(line);
    const cells: string[] = [];
    let cell = active.getNullCell();
    for (let column = 0; column < terminal.cols; column++) {
      cell = row?.getCell(column, cell) ?? cell;
      cells.push(cell.getWidth() === 0 ? '' : cell.getChars() || ' ');
    }
    return {
      cols: terminal.cols,
      line,
      column: active.cursorX,
      cells,
      plain: active.type === 'normal' && terminal.modes.mouseTrackingMode === 'none' && !cursorHidden,
    };
  };
}
