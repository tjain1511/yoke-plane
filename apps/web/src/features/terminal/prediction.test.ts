import { Terminal } from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { type PredictionMode, Predictor } from './prediction.ts';
import { watchScreen } from './screen-view.ts';

const PROMPT = 'yoke@machine:~$ ';
const LEFT = '\x1b[D';
const RIGHT = '\x1b[C';
const ERASE = '\x7f';

/** A person at a real emulator, a shell far away, and a clock that the test moves. */
class Distance {
  readonly terminal = new Terminal({ cols: 80, rows: 10, allowProposedApi: true });
  readonly view = watchScreen(this.terminal);
  readonly predictor: Predictor;
  now = 1_000;
  /** What the person saw at some time, and what the shell had said by then. */
  #coming: { at: number; text: string }[] = [];
  readonly oneWay: number;

  constructor({ mode = 'auto', roundTrip = 200 }: { mode?: PredictionMode; roundTrip?: number } = {}) {
    this.predictor = new Predictor(mode);
    this.predictor.measured(roundTrip);
    this.oneWay = roundTrip / 2;
  }

  /** Something arrives now. */
  async say(text: string): Promise<void> {
    await new Promise<void>((resolve) => {
      this.terminal.write(text, resolve);
    });
    this.predictor.observe(this.view(), this.now);
  }
  /** Types without letting time pass. */
  type(...keys: string[]): void {
    for (const key of keys) this.predictor.type(key, this.view(), this.now);
  }
  /** Something will arrive after one round trip. */
  answer(text: string, late = 0): void {
    this.#coming.push({ at: this.now + 2 * this.oneWay + late, text });
  }
  async wait(ms: number): Promise<void> {
    const until = this.now + ms;
    for (;;) {
      const [next] = this.#coming;
      const dueAt = this.predictor.dueAt ?? Infinity;
      if (next && next.at <= until && next.at <= dueAt) {
        this.#coming.shift();
        this.now = Math.max(this.now, next.at);
        await this.say(next.text);
      } else if (dueAt <= until) {
        this.now = Math.max(this.now, dueAt);
        this.predictor.tick(this.view(), this.now);
      } else break;
    }
    this.now = until;
  }

  /** The line on the screen as a person sees it, with the place of the cursor. */
  get seen(): string {
    const view = this.view();
    const prediction = this.predictor.prediction(view);
    const cells = [...view.cells];
    for (const { column, text } of prediction?.cells ?? []) cells[column] = text;
    const column = prediction?.column ?? view.column;
    return `${cells.slice(0, column).join('')}|${cells.slice(column).join('').trimEnd()}`;
  }
  /** What the emulator holds, which only the shell writes. */
  get real(): string {
    return this.view().cells.join('').trimEnd();
  }
}

/** At a prompt that is known to echo. */
async function atPrompt(options?: { mode?: PredictionMode; roundTrip?: number }): Promise<Distance> {
  const shell = new Distance(options);
  await shell.say(PROMPT);
  shell.type('x');
  shell.answer('x');
  await shell.wait(500);
  shell.type(ERASE);
  shell.answer('\b\x1b[K');
  await shell.wait(500);
  expect(shell.seen).toBe(`${PROMPT}|`);
  return shell;
}

describe('typing', () => {
  it('waits for the first echo of a line it does not know, then runs ahead of the shell', async () => {
    const shell = new Distance();
    await shell.say(PROMPT);
    shell.type('l');
    shell.answer('l');
    expect(shell.seen).toBe(`${PROMPT}|`);
    await shell.wait(100);
    shell.type('s');
    shell.answer('s');
    expect(shell.seen).toBe(`${PROMPT}|`);
    await shell.wait(100);
    expect(shell.real).toBe(`${PROMPT}l`);
    expect(shell.seen).toBe(`${PROMPT}ls|`);
    await shell.wait(100);
    expect(shell.real).toBe(`${PROMPT}ls`);
    expect(shell.predictor.prediction(shell.view())).toBeUndefined();
  });

  it('shows keys at once at a prompt that echoed before, and never touches the real screen', async () => {
    const shell = await atPrompt();
    for (const key of 'git status') {
      shell.type(key);
      shell.answer(key);
    }
    expect(shell.seen).toBe(`${PROMPT}git status|`);
    expect(shell.real).toBe(PROMPT.trimEnd());
    await shell.wait(250);
    expect(shell.real).toBe(`${PROMPT}git status`);
    expect(shell.seen).toBe(`${PROMPT}git status|`);
  });

  it('knows the prompt of another directory by its end', async () => {
    const shell = await atPrompt();
    shell.type(...Array.from('cd /tmp'), '\r');
    shell.answer('cd /tmp\r\nyoke@machine:/tmp$ ');
    await shell.wait(400);
    shell.type('l', 's');
    expect(shell.seen).toBe('yoke@machine:/tmp$ ls|');
    // One that did not echo is forgotten, with all that end like it.
    await shell.wait(3_000);
    await shell.say(`\r\n${PROMPT}`);
    shell.type('l');
    expect(shell.seen).toBe(`${PROMPT}|`);
  });

  it('marks what is ahead of the shell only where somebody would see the difference', async () => {
    for (const [roundTrip, tentative] of [
      [45, false],
      [250, true],
    ] as const) {
      const shell = await atPrompt({ roundTrip });
      shell.type('a');
      expect(shell.predictor.prediction(shell.view())).toMatchObject({ tentative });
    }
  });

  it('shows erasing and moving, and inserts between what is there', async () => {
    const shell = await atPrompt();
    shell.type('c', 'a', 't', 's', ERASE);
    expect(shell.seen).toBe(`${PROMPT}cat|`);
    shell.type(LEFT, LEFT);
    expect(shell.seen).toBe(`${PROMPT}c|at`);
    shell.type('h');
    expect(shell.seen).toBe(`${PROMPT}ch|at`);
    shell.type(RIGHT, ERASE);
    expect(shell.seen).toBe(`${PROMPT}ch|t`);
    // As bash answers all of it.
    shell.answer('cats\b\x1b[K\b\bhat\b\b\x1b[C\bt\x1b[K\b');
    await shell.wait(250);
    expect(shell.real).toBe(`${PROMPT}cht`);
    expect(shell.seen).toBe(`${PROMPT}ch|t`);
    expect(shell.predictor.prediction(shell.view())).toBeUndefined();
  });

  it('does not erase the prompt or move into it', async () => {
    const shell = await atPrompt();
    shell.type('a', ERASE, ERASE, LEFT);
    expect(shell.seen).toBe(`${PROMPT}|`);
  });

  it('leaves what stands at the right edge where it is', async () => {
    const shell = new Distance();
    await shell.say(`${PROMPT}\x1b7\x1b[56G12:34\x1b8`);
    shell.type('a');
    shell.answer('a');
    await shell.wait(300);
    shell.type('b', 'c', LEFT, 'd');
    expect(shell.seen).toMatch(/\$ abd\|c {30,}12:34$/);
  });

  it('writes over a suggestion that the shell shows after the cursor', async () => {
    const shell = new Distance();
    await shell.say(PROMPT);
    shell.type('g');
    shell.answer('g\x1b[90mit status\x1b[0m\x1b[9D');
    await shell.wait(300);
    expect(shell.seen).toBe(`${PROMPT}g|it status`);
    shell.type('o');
    expect(shell.seen).toBe(`${PROMPT}go|t status`);
    // Takes the suggestion, which only the shell knows.
    shell.type(RIGHT);
    expect(shell.seen).toBe(`${PROMPT}go|t status`);
  });
});

describe('a way that is slow and uneven', () => {
  it('keeps the line steady while echoes come late, alone or many at once', async () => {
    const shell = await atPrompt({ roundTrip: 300 });
    const command = 'curl -s https://example.test/a?b=c | head -n 5';
    let late = 0;
    for (const [index, key] of Array.from(command).entries()) {
      shell.type(key);
      late = Math.max(late - 90, (index * 37) % 140);
      shell.answer(key, late);
      expect(shell.seen).toBe(`${PROMPT}${command.slice(0, index + 1)}|`);
      await shell.wait(90);
      expect(shell.seen).toBe(`${PROMPT}${command.slice(0, index + 1)}|`);
    }
    await shell.wait(600);
    expect(shell.real).toBe(`${PROMPT}${command}`);
  });

  it('is not confused by a line editor that writes the word again, in pieces', async () => {
    const shell = await atPrompt();
    shell.type('l');
    shell.answer('\x1b[31ml\x1b[0m');
    await shell.wait(50);
    shell.type('s');
    shell.answer('\b');
    shell.answer('\x1b[32mls\x1b[0m', 20);
    for (let step = 0; step < 40; step++) {
      expect(shell.seen).toBe(`${PROMPT}ls|`);
      await shell.wait(10);
    }
    expect(shell.real).toBe(`${PROMPT}ls`);
  });

  it('finds the place of what was typed ahead of the next prompt', async () => {
    const shell = await atPrompt();
    shell.type('l', 's', '\r');
    shell.answer(`ls\r\nREADME.md\r\n${PROMPT}`);
    await shell.wait(110);
    shell.type('p');
    shell.answer('p');
    await shell.wait(80);
    shell.type('w');
    shell.answer('w');
    expect(shell.seen).toBe(`${PROMPT}ls|`);
    await shell.wait(20);
    expect(shell.real).toBe(PROMPT.trimEnd());
    expect(shell.seen).toBe(`${PROMPT}pw|`);
    shell.type('d');
    shell.answer('d');
    expect(shell.seen).toBe(`${PROMPT}pwd|`);
    await shell.wait(400);
    expect(shell.real).toBe(`${PROMPT}pwd`);
    expect(shell.seen).toBe(`${PROMPT}pwd|`);
  });

  it('waits as long as it takes while nothing can arrive', async () => {
    const shell = await atPrompt();
    shell.type('a');
    shell.predictor.stalled = true;
    await shell.wait(60_000);
    expect(shell.seen).toBe(`${PROMPT}a|`);
    shell.predictor.stalled = false;
    await shell.say('a');
    expect(shell.seen).toBe(`${PROMPT}a|`);
    expect(shell.predictor.prediction(shell.view())).toBeUndefined();
  });
});

describe('when it was wrong', () => {
  it('takes the keys back, and says nothing more until an echo was right', async () => {
    const shell = await atPrompt();
    shell.type('j');
    shell.answer('[down]');
    await shell.wait(200);
    // The rest might still come.
    expect(shell.seen).toBe(`${PROMPT}j|`);
    await shell.wait(90);
    expect(shell.seen).toBe(`${PROMPT}[down]|`);
    await shell.wait(500);
    shell.type('k');
    shell.answer('k');
    expect(shell.seen).toBe(`${PROMPT}[down]|`);
    await shell.wait(250);
    shell.type('l');
    expect(shell.seen).toBe(`${PROMPT}[down]kl|`);
  });

  it('takes them back when nothing comes at all', async () => {
    const shell = await atPrompt();
    shell.type('q', 'q');
    expect(shell.seen).toBe(`${PROMPT}qq|`);
    await shell.wait(3_000);
    expect(shell.seen).toBe(`${PROMPT}|`);
    shell.type('q');
    expect(shell.seen).toBe(`${PROMPT}|`);
  });

  it('gives way to other output on the line', async () => {
    const shell = await atPrompt();
    shell.type('a');
    await shell.say(`\r\n[1]+  Done   sleep 5\r\n${PROMPT}`);
    await shell.wait(100);
    expect(shell.predictor.prediction(shell.view())).toBeUndefined();
    await shell.say('a');
    expect(shell.seen).toBe(`${PROMPT}a|`);
  });
});

describe('where it is silent', () => {
  it('never shows a password', async () => {
    const shell = await atPrompt();
    const seen: string[] = [];
    shell.type(...Array.from('sudo ls'), '\r');
    shell.answer('sudo ls\r\n[sudo] password for yoke: ');
    await shell.wait(300);
    for (const key of 'hunter2') {
      shell.type(key);
      seen.push(shell.seen);
      await shell.wait(150);
      seen.push(shell.seen);
    }
    shell.type('\r');
    shell.answer(`\r\nREADME.md\r\n${PROMPT}`);
    await shell.wait(400);
    expect(new Set(seen)).toEqual(new Set(['[sudo] password for yoke: |']));
    // And works again after it.
    shell.type('l');
    expect(shell.seen).toBe(`${PROMPT}l|`);
  });

  it('shows no password that was typed before the question was there', async () => {
    const shell = await atPrompt();
    shell.type('s', 'u', '\r');
    shell.answer('su\r\nPassword: ');
    await shell.wait(150);
    shell.type('a', 'b');
    await shell.wait(60);
    expect(shell.seen).toBe('Password: |');
    await shell.wait(2_000);
    shell.type('c');
    expect(shell.seen).toBe('Password: |');
  });

  it('does not trust a question that echoed once', async () => {
    const shell = await atPrompt();
    for (const question of ['Name: ', '> ']) {
      shell.type('\r');
      shell.answer(`\r\n${question}`);
      await shell.wait(300);
      shell.type('a');
      shell.answer(`a\r\n${question}`);
      await shell.wait(300);
      shell.type('s');
      expect(shell.seen).toBe(`${question}|`);
      await shell.wait(3_000);
    }
  });

  it('leaves programs alone that take the whole screen, the cursor or the mouse', async () => {
    for (const [enter, leave] of [
      ['\x1b[?1049h\x1b[H', '\x1b[?1049l'],
      ['\x1b[?25l', '\x1b[?25h'],
      ['\x1b[?1000h', '\x1b[?1000l'],
    ] as const) {
      const shell = await atPrompt();
      await shell.say(enter);
      shell.type('j', 'j', 'a');
      expect(shell.predictor.prediction(shell.view()), enter).toBeUndefined();
      await shell.say(`text ${leave}`);
      await shell.say(`\r\n${PROMPT}`);
      await shell.wait(1_000);
      shell.type('a');
      shell.answer('a');
      await shell.wait(300);
      shell.type('b');
      expect(shell.seen, enter).toBe(`${PROMPT}ab|`);
    }
  });

  it('does not guess what is pasted, completed, looked up or drawn wide', async () => {
    for (const key of ['\x1b[200~echo a\x1b[201~', 'echo a', '\t', '\x1b[A', '\x12', '漢', 'e\u0301']) {
      const shell = await atPrompt();
      shell.type('e', key, 'x');
      expect(shell.seen, key).toBe(`${PROMPT}e|`);
    }
  });

  it('goes on after a completion, at the same prompt', async () => {
    const shell = await atPrompt();
    shell.type('c', 'a', 't', ' ', 'R', '\t');
    shell.answer('cat README.md ');
    await shell.wait(300);
    expect(shell.seen).toBe(`${PROMPT}cat README.md |`);
    shell.type('|');
    expect(shell.seen).toBe(`${PROMPT}cat README.md ||`);
  });

  it('stops where the line would wrap', async () => {
    const shell = await atPrompt();
    shell.type(...Array.from('x'.repeat(100)));
    expect(shell.seen).toBe(`${PROMPT}${'x'.repeat(80 - 1 - PROMPT.length)}|`);
  });

  it('ignores what the emulator answers by itself', async () => {
    const shell = await atPrompt();
    shell.type('a', '\x1b[1;5R', '\x1b[?1;2c', '\x1b[I', '\x1b]11;rgb:00/00/00\x07', 'b');
    expect(shell.seen).toBe(`${PROMPT}ab|`);
  });

  it('depends on the distance, unless somebody chose', async () => {
    const near = await atPrompt({ roundTrip: 10 });
    near.type('a');
    expect(near.seen).toBe(`${PROMPT}|`);
    // The way gets longer.
    for (let count = 0; count < 5; count++) near.predictor.measured(200);
    expect(near.seen).toBe(`${PROMPT}a|`);
    near.predictor.mode = 'off';
    expect(near.seen).toBe(`${PROMPT}|`);
    const always = await atPrompt({ mode: 'on', roundTrip: 1 });
    always.type('a');
    expect(always.seen).toBe(`${PROMPT}a|`);
  });
});
