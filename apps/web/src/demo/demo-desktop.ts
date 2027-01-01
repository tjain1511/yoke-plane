import { AccessClientFrame, type AccessServerFrame } from '@yoke/contracts';
import type { AccessSocket } from '../services.tsx';

/** The sessions of the desktops that were opened, by grant. */
export const DEMO_DESKTOPS = new Map<string, string>();

const SCREEN = { width: 960, height: 600 };
const FONT = '14px monospace';

/** A picture of a machine at work. It is drawn once, and a click leaves a mark on it. */
function draw(context: CanvasRenderingContext2D): void {
  const { width, height } = SCREEN;
  const box = (colour: string, x: number, y: number, w: number, h: number) => {
    context.fillStyle = colour;
    context.fillRect(x, y, w, h);
  };
  const say = (text: string, x: number, y: number, colour = '#e6e8ec', font = FONT) => {
    context.font = font;
    context.fillStyle = colour;
    context.fillText(text, x, y);
  };
  box('#30353f', 0, 0, width, height);
  box('#20232a', 0, height - 30, width, 30);
  say('Terminal    Browser', 14, height - 10);
  say('10:24', width - 56, height - 10);
  box('#3d4452', 60, 50, 620, 420);
  say('Harbor Bikes - Browser', 72, 68, '#ffffff');
  box('#ffffff', 63, 76, 614, 391);
  box('#eef1f6', 63, 76, 614, 34);
  say('http://127.0.0.1:3000/bikes', 80, 98, '#30353f');
  say('Harbor Bikes', 90, 158, '#16181d', 'bold 26px sans-serif');
  for (const [index, name] of ['City', 'Cargo', 'Touring'].entries()) {
    box(['#dce8ff', '#ffe6d5', '#dff3e4'][index] ?? '', 90 + index * 190, 190, 170, 150);
    say(name, 104 + index * 190, 364, '#16181d', '16px sans-serif');
  }
  box('#3d4452', 470, 330, 420, 200);
  say('Terminal', 482, 348, '#ffffff');
  box('#16181d', 473, 356, 414, 171);
  say('$ npm run dev', 484, 380);
  say('ready on http://127.0.0.1:3000', 484, 402, '#7fd18c');
  say('GET /bikes 200 in 12 ms', 484, 424);
}

/** A VNC server without a machine: it shows one picture and takes every key without a word. */
class DemoDesktop extends EventTarget {
  binaryType: BinaryType = 'arraybuffer';
  readyState = 1;
  #left: number[] = [];
  #received = 0;
  /** The start of the conversation is a number of bytes, and then come messages. */
  #opening = 12 + 1 + 1;
  readonly #context = Object.assign(document.createElement('canvas'), SCREEN).getContext('2d');

  constructor(steps: AccessServerFrame[], isStuck: boolean) {
    super();
    if (this.#context) draw(this.#context);
    for (const [index, frame] of steps.entries()) {
      setTimeout(() => {
        this.#frame(frame);
      }, 100 * index);
    }
    if (isStuck) return;
    setTimeout(
      () => {
        this.#frame({
          type: 'ready',
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          flow: { resumeKey: crypto.randomUUID(), received: 0 },
        });
        this.#bytes([...new TextEncoder().encode('RFB 003.008\n'), 1, 1, 0, 0, 0, 0]);
      },
      100 * steps.length + 200,
    );
  }

  send(data: string | Uint8Array) {
    if (typeof data === 'string') {
      const frame = AccessClientFrame.parse(JSON.parse(data));
      if (frame.type === 'ping') {
        this.#frame({
          type: 'pong',
          id: frame.id,
          received: this.#received,
          machineMs: 41,
          parts: { relayMs: 0.1, runtimeMs: 0.1, answerMs: 4 },
        });
      }
      return;
    }
    this.#received += data.length;
    this.#left.push(...data);
    this.#read();
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }

  #read() {
    if (this.#opening > 0) {
      const taken = this.#left.splice(0, this.#opening).length;
      this.#opening -= taken;
      // Never within the call: the client is still in the middle of what it does.
      if (this.#opening === 0) {
        setTimeout(() => {
          this.#greet();
        });
      }
    }
    for (;;) {
      const [kind, , high = 0, low = 0] = this.#left;
      if (kind === undefined || this.#opening > 0) return;
      const sizes: Record<number, number> = {
        0: 20,
        2: 4 + 4 * (high * 256 + low),
        3: 10,
        4: 8,
        5: 6,
        150: 10,
      };
      const length = sizes[kind];
      // Longer ones, such as a text that was copied, are not needed for a picture.
      if (length === undefined) this.#left = [];
      else if (this.#left.length < length) return;
      else {
        const message = this.#left.splice(0, length);
        if (kind === 3 && message[1] === 0) {
          setTimeout(() => {
            this.#show();
          });
        }
      }
    }
  }

  #greet() {
    const { width, height } = SCREEN;
    const name = [...new TextEncoder().encode('Yoke Plane')];
    const size = [width >> 8, width & 255, height >> 8, height & 255];
    const format = [32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0];
    this.#bytes([...size, ...format, 0, 0, 0, name.length, ...name]);
  }

  #show() {
    const { width, height } = SCREEN;
    const pixels =
      this.#context?.getImageData(0, 0, width, height).data ?? new Uint8Array(width * height * 4);
    const size = [width >> 8, width & 255, height >> 8, height & 255];
    const head = [0, 0, 0, 1, 0, 0, 0, 0, ...size, 0, 0, 0, 0];
    const whole = new Uint8Array(head.length + pixels.length);
    whole.set(head);
    whole.set(pixels, head.length);
    this.#send(whole.buffer);
  }

  #bytes(bytes: number[]) {
    this.#send(new Uint8Array(bytes).buffer);
  }
  #frame(frame: AccessServerFrame) {
    this.#send(JSON.stringify(frame));
  }
  #send(data: string | ArrayBuffer) {
    if (this.readyState === 1) this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

/** The desktop of a grant, or null for a terminal. */
export function openDemoDesktop(path: string): AccessSocket | null {
  const sessionId = DEMO_DESKTOPS.get(/access\/([^/]+)\/stream/.exec(path)?.[1] ?? '');
  if (sessionId === undefined) return null;
  // `?desktop=installing` and `?desktop=failed` in the address of the page.
  const wanted = new URLSearchParams(location.search).get('desktop');
  if (wanted === 'installing') return new DemoDesktop([{ type: 'preparing', step: 'installing' }], true);
  if (wanted === 'failed') {
    const problem = 'unsupported_system';
    return new DemoDesktop([{ type: 'ended', reason: 'refused_by_machine', problem }], true);
  }
  return new DemoDesktop([{ type: 'preparing', step: 'starting' }], false);
}
