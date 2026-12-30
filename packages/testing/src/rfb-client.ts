/**
 * The smallest VNC client that sees something: RFB 3.8 without a password, 32 bits per pixel, raw pictures.
 * It has no connection of its own: `receive` takes what came, and `send` gets what goes.
 */
export class RfbClient {
  readonly #send: (bytes: Buffer) => void;
  #buffer = Buffer.alloc(0);
  readonly #steps: Generator<number, void, Buffer>;
  #wanted: number;
  width = 0;
  height = 0;
  name = '';
  /** Blue, green, red and nothing, for each pixel. */
  pixels = Buffer.alloc(0);
  updates = 0;
  copied: string[] = [];

  constructor(send: (bytes: Buffer) => void) {
    this.#send = send;
    this.#steps = this.#read();
    this.#wanted = this.#steps.next().value ?? Infinity;
  }

  receive(bytes: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, bytes]);
    while (this.#buffer.length >= this.#wanted) {
      const taken = this.#buffer.subarray(0, this.#wanted);
      this.#buffer = this.#buffer.subarray(this.#wanted);
      this.#wanted = this.#steps.next(taken).value ?? Infinity;
    }
  }

  /** The next message says what comes after it, so reading is a program that asks for bytes. */
  *#read(): Generator<number, void, Buffer> {
    const version = yield 12;
    if (version.toString() !== 'RFB 003.008\n') throw new Error(`not a VNC server: ${version.toString()}`);
    this.#send(version);
    const kinds = yield (yield 1)[0] ?? 0;
    if (!kinds.includes(1)) throw new Error('the server wants a password');
    this.#send(Buffer.from([1]));
    if ((yield 4).readUInt32BE() !== 0) throw new Error('the server refused');
    this.#send(Buffer.from([1]));
    const init = yield 24;
    this.#resize(init.readUInt16BE(0), init.readUInt16BE(2));
    this.name = (yield init.readUInt32BE(20)).toString();
    // 32 bits, 24 of them used, little endian, true colour, with red in the third byte.
    this.#send(Buffer.from([0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0]));
    // Raw, and a desktop that changes its size.
    this.#send(Buffer.from([2, 0, 0, 2, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0x21]));
    this.look(false);
    for (;;) {
      const [kind] = yield 1;
      if (kind === 0) {
        for (let left = (yield 3).readUInt16BE(1); left > 0; left--) yield* this.#rectangle();
        this.updates += 1;
      } else if (kind === 3) {
        this.copied.push((yield (yield 7).readUInt32BE(3)).toString('latin1'));
      } else if (kind !== 2) {
        throw new Error(`unexpected message ${String(kind)}`);
      }
    }
  }

  *#rectangle(): Generator<number, void, Buffer> {
    const head = yield 12;
    const [x, y, width, height] = [0, 2, 4, 6].map((at) => head.readUInt16BE(at)) as [
      number,
      number,
      number,
      number,
    ];
    if (head.readInt32BE(8) === -223) {
      this.#resize(width, height);
      return;
    }
    const picture = yield width * height * 4;
    for (let row = 0; row < height; row++) {
      picture.copy(this.pixels, ((y + row) * this.width + x) * 4, row * width * 4, (row + 1) * width * 4);
    }
  }

  #resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.pixels = Buffer.alloc(width * height * 4);
  }

  /** Asks for the screen, or for what changes on it. */
  look(changesOnly = true): void {
    const request = Buffer.alloc(10);
    request.set([3, changesOnly ? 1 : 0]);
    request.writeUInt16BE(this.width, 6);
    request.writeUInt16BE(this.height, 8);
    this.#send(request);
  }

  press(keysym: number): void {
    for (const down of [1, 0]) {
      const message = Buffer.from([4, down, 0, 0, 0, 0, 0, 0]);
      message.writeUInt32BE(keysym, 4);
      this.#send(message);
    }
  }

  copy(text: string): void {
    const head = Buffer.from([6, 0, 0, 0, 0, 0, 0, 0]);
    head.writeUInt32BE(text.length, 4);
    this.#send(Buffer.concat([head, Buffer.from(text, 'latin1')]));
  }

  /** The share of the screen that has a colour, given as `#rrggbb`. */
  shareOf(colour: string): number {
    const wanted = Number.parseInt(colour.slice(1), 16);
    let found = 0;
    for (let at = 0; at < this.pixels.length; at += 4) {
      if ((this.pixels.readUInt32LE(at) & 0xffffff) === wanted) found += 1;
    }
    return this.pixels.length === 0 ? 0 : (found * 4) / this.pixels.length;
  }
}
