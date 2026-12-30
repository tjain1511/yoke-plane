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
    this.#listener({ data: new Uint8Array(data).buffer });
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
