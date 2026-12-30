/** `RFB 003.008` and the end of the line. */
const VERSION_BYTES = 12;

/**
 * The connection as the VNC client wants it: a WebSocket that is open already. Behind it the real one may
 * break and come back, without a byte missing. What the machine says before the client is loaded waits.
 */
export class DesktopChannel {
  readonly protocol = '';
  binaryType: BinaryType = 'arraybuffer';
  readyState = 1;
  onopen: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null = null;
  onerror: (() => void) | null = null;
  #listener: ((event: { data: ArrayBuffer }) => void) | null = null;
  #isHeard = false;
  #told = 0;
  #early: [Uint8Array, () => void][] = [];
  readonly #send: (bytes: Uint8Array<ArrayBuffer>) => void;

  constructor(send: (bytes: Uint8Array<ArrayBuffer>) => void) {
    this.#send = send;
  }

  get onmessage() {
    return this.#listener;
  }
  /** The client sets this in the middle of its start, and understands nothing before the end of it. */
  set onmessage(listener: ((event: { data: ArrayBuffer }) => void) | null) {
    this.#listener = listener;
    queueMicrotask(() => {
      if (!this.#listener) return;
      this.#isHeard = true;
      for (const [data, drawn] of this.#early.splice(0)) this.receive(data, drawn);
    });
  }

  receive(data: Uint8Array, drawn: () => void): void {
    if (!this.#listener || !this.#isHeard) {
      this.#early.push([data, drawn]);
      return;
    }
    // The client answers the version and then looks at nothing before another message comes, but the machine
    // sends the version and all that follows at once.
    const rest = Math.max(0, VERSION_BYTES - this.#told);
    this.#told += data.length;
    for (const part of rest === 0 ? [data] : [data.subarray(0, rest), data.subarray(rest)]) {
      if (part.length > 0) this.#listener({ data: new Uint8Array(part).buffer });
    }
    drawn();
  }

  /** The client uses its buffer again, and we may have to send this a second time. */
  send(data: Uint8Array): void {
    if (this.readyState === 1) this.#send(new Uint8Array(data));
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: '', wasClean: true });
  }
}
