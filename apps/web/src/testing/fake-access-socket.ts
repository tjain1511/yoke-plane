import type { AccessClientFrame, AccessServerFrame } from '@yoke/contracts';
import { act } from '@testing-library/react';

/** The socket of a terminal, whose other end does what the test says. */
export class FakeAccessSocket extends EventTarget {
  binaryType: BinaryType = 'blob';
  readyState = 1;
  readonly path: string;
  readonly frames: unknown[] = [];
  typed = '';
  /** How the app closed it. Null for no code, which ends the shell. */
  closedWith: number | null | undefined;

  constructor(path: string) {
    super();
    this.path = path;
  }

  send(data: string | Uint8Array) {
    if (typeof data === 'string') this.frames.push(JSON.parse(data));
    else this.typed += new TextDecoder().decode(data);
  }
  close(code?: number) {
    this.closedWith = code ?? null;
    this.readyState = 3;
  }

  /** The control frames of one type. */
  of(type: AccessClientFrame['type']) {
    return this.frames.filter((frame) => (frame as AccessClientFrame).type === type);
  }

  tell(frame: AccessServerFrame) {
    this.#receive(JSON.stringify(frame));
  }
  print(text: string) {
    this.#receive(new TextEncoder().encode(text).buffer);
  }
  drop(code = 1006) {
    act(() => {
      this.readyState = 3;
      this.dispatchEvent(new CloseEvent('close', { code }));
    });
  }
  #receive(data: string | ArrayBuffer) {
    act(() => {
      this.dispatchEvent(new MessageEvent('message', { data }));
    });
  }
}
