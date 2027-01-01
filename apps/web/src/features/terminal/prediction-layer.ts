import type { Terminal } from '@xterm/xterm';
import { type PredictionMode, Predictor } from './prediction.ts';
import { watchScreen } from './screen-view.ts';

/** Draws predictions above the emulator, which never learns of them. */
export class PredictionLayer {
  readonly #terminal: Terminal;
  readonly #predictor: Predictor;
  readonly #view: ReturnType<typeof watchScreen>;
  readonly #layer = document.createElement('div');
  #screen: HTMLElement | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(terminal: Terminal, mode: PredictionMode) {
    this.#terminal = terminal;
    this.#predictor = new Predictor(mode);
    this.#view = watchScreen(terminal);
    this.#layer.className = 'pointer-events-none absolute inset-0 z-10 overflow-hidden';
    this.#layer.ariaHidden = 'true';
    this.#layer.dataset['predictions'] = '';
    terminal.onScroll(() => {
      this.#draw();
    });
    terminal.onResize(() => {
      this.reset();
    });
  }

  /** Once the emulator is part of the page. */
  attach(): void {
    this.#screen = this.#terminal.element?.querySelector<HTMLElement>('.xterm-screen') ?? null;
    this.#screen?.append(this.#layer);
  }

  set mode(mode: PredictionMode) {
    this.#predictor.mode = mode;
    this.#draw();
  }
  set stalled(stalled: boolean) {
    this.#predictor.stalled = stalled;
    this.#wait();
  }

  measured(ms: number): void {
    this.#predictor.measured(ms);
    this.#draw();
  }
  type(text: string): void {
    this.#predictor.type(text, this.#view(), performance.now());
    this.#draw();
  }
  /** The emulator took output of the shell. */
  observe(): void {
    this.#predictor.observe(this.#view(), performance.now());
    this.#draw();
  }
  reset(): void {
    this.#predictor.reset();
    this.#draw();
  }
  dispose(): void {
    clearTimeout(this.#timer);
    this.#layer.remove();
  }

  #wait(): void {
    clearTimeout(this.#timer);
    const { dueAt } = this.#predictor;
    if (dueAt === undefined) return;
    this.#timer = setTimeout(
      () => {
        this.#predictor.tick(this.#view(), performance.now());
        this.#draw();
      },
      Math.max(1, Math.ceil(dueAt - performance.now())),
    );
  }

  #draw(): void {
    this.#wait();
    const view = this.#view();
    const prediction = this.#predictor.prediction(view);
    const { cols, rows, buffer } = this.#terminal;
    const row = prediction ? prediction.line - buffer.active.viewportY : -1;
    if (!prediction || !this.#screen || row < 0 || row >= rows) {
      if (this.#layer.firstChild) this.#layer.replaceChildren();
      return;
    }
    const cell = { width: this.#screen.clientWidth / cols, height: this.#screen.clientHeight / rows };
    const { fontFamily = '', fontSize = 14 } = this.#terminal.options;
    Object.assign(this.#layer.style, {
      fontFamily,
      fontSize: `${String(fontSize)}px`,
      lineHeight: `${String(cell.height)}px`,
    });
    const place = (column: number, text: string, look: string) => {
      const span = document.createElement('span');
      span.className = `absolute whitespace-pre ${look}`;
      span.textContent = text;
      Object.assign(span.style, {
        left: `${String(column * cell.width)}px`,
        top: `${String(row * cell.height)}px`,
        width: `${String(cell.width)}px`,
        height: `${String(cell.height)}px`,
      });
      return span;
    };
    const texts = new Map(prediction.cells.map(({ column, text }) => [column, text]));
    const spans = prediction.cells.map(({ column, text }) =>
      place(
        column,
        text,
        `bg-background ${prediction.tentative ? 'text-muted-foreground' : 'text-foreground'}`,
      ),
    );
    // Covers the cursor of the emulator, which is still where the shell last said.
    if (view.line === prediction.line && !texts.has(view.column)) {
      spans.push(place(view.column, view.cells[view.column] ?? ' ', 'bg-background text-foreground'));
    }
    const under = texts.get(prediction.column) ?? view.cells[prediction.column] ?? ' ';
    spans.push(place(prediction.column, under, 'bg-foreground text-background'));
    this.#layer.replaceChildren(...spans);
  }
}
