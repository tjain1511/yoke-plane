import {
  type AccessClientFrame,
  type AccessDelays,
  type AccessEndReason,
  type AccessOpened,
  AccessServerFrame,
  type DesktopProblem,
  type DesktopStep,
  TERMINAL_ACK_BYTES,
} from '@yoke/contracts';
import { errorMessage } from '../../api/api-error.ts';
import { withQuery } from '../../api/client.ts';
import type { AccessSocket } from '../../services.tsx';
import { ELSEWHERE, END_TEXTS, type EndText, LOST } from './end-texts.ts';

export type TerminalState =
  | { status: 'connecting' }
  | { status: 'connected' }
  /** The shell goes on, and what it says meanwhile comes later. */
  | { status: 'reconnecting' }
  /** Without a reason, the connection was lost or never made. */
  | ({ status: 'ended'; reason?: AccessEndReason } & EndText);

/** What is said about an end. The desktop has words of its own. */
export interface LinkTexts {
  ended: (reason: AccessEndReason, problem?: DesktopProblem) => EndText;
  lost: EndText;
  notOpened: string;
}
const TERMINAL_TEXTS: LinkTexts = {
  ended: (reason) => END_TEXTS[reason],
  lost: LOST,
  notOpened: 'The terminal could not be opened',
};

/** How long a key takes to the machine and back, without what the shell does with it. */
export interface Latency {
  totalMs: number;
  /** The part of it between the platform and the machine. Null while it is not known. */
  machineMs: number | null;
  /** What is not distance. Null from an older platform. */
  parts: AccessDelays | null;
}

export interface TerminalLinkOptions {
  open: () => Promise<AccessOpened>;
  openSocket: (path: string) => AccessSocket;
  /** Why a grant ended, or null while it is open. */
  endReason: (grantId: string) => Promise<AccessEndReason | null>;
  /** Ends a grant whose socket is gone. */
  abandon: (grantId: string) => void;
  /** Goes on with a terminal that this browser had before the page was loaded again. */
  resume?: KeptTerminal | undefined;
  /** What `resume` needs later. Null when there is nothing to go on with any more. */
  onKept?: (kept: KeptTerminal | null) => void;
  /** `drawn` has to be called once this is on the screen, for the shell to go on. */
  onOutput: (data: Uint8Array, drawn: () => void) => void;
  onState: (state: TerminalState) => void;
  onLatency: (latency: Latency) => void;
  texts?: LinkTexts;
  /** The machine is still at work on its desktop. */
  onPreparing?: (step: DesktopStep) => void;
}

/** A terminal that outlives its page. The key works once, and only in the same sign-in. */
export interface KeptTerminal {
  grantId: string;
  path: string;
  resumeKey: string;
}

const OPEN = 1;
/** The largest message of the api is 1 MiB, but smaller ones let Ctrl+C pass sooner. */
const PIECE_BYTES = 64 * 1024;
const PING_MS = 4_000;
/** Without an answer for that long the connection is dead, although nobody said so. */
const SILENCE_MS = 8_000;
/** The api keeps the shell for longer. */
const COME_BACK_MS = 55_000;
const RETRY_MS = { first: 250, longest: 4_000 };
/** Not a goodbye: the api waits for a new connection. */
const DEAD = 4000;
/** The api says it to the connection in whose place another one came. */
const TAKEN_OVER = 4001;
/** What may be typed ahead while there is no connection. */
const TYPED_AHEAD_BYTES = 4 * 1024;

const encoder = new TextEncoder();

/**
 * The browser's end of one shell. Sends at once, says how much was drawn, measures the distance, and gets
 * the connection back when the network drops it: the api keeps what was on its way, and so does this.
 */
export class TerminalLink {
  readonly #options: TerminalLinkOptions;
  readonly #texts: LinkTexts;
  #socket: AccessSocket | undefined;
  #grant: { id: string; path: string } | undefined;
  #over = false;
  #joined = false;
  #size: { cols: number; rows: number } | undefined;
  /** What it may come back with. An older api gives none. */
  #resumeKey: string | undefined;
  #received = 0;
  #drawn = 0;
  #acknowledged = 0;
  /** Input that the api has not confirmed, and how much came before it. */
  #unconfirmed: Uint8Array<ArrayBuffer>[] = [];
  #confirmed = 0;
  #typedAhead = 0;
  /** The page has nothing of what was there before. */
  #replay = false;
  #ping: { id: number; at: number } | undefined;
  #pings = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #lostAt: number | undefined;
  #attempts = 0;

  constructor(options: TerminalLinkOptions) {
    this.#options = options;
    this.#texts = options.texts ?? TERMINAL_TEXTS;
  }

  start(): void {
    const { resume } = this.#options;
    if (resume) {
      this.#grant = { id: resume.grantId, path: resume.path };
      this.#lostAt = performance.now();
      this.#replay = true;
      this.#resumeKey = resume.resumeKey;
      window.addEventListener('online', this.#online);
      // A page that leaves at once opens no connection.
      queueMicrotask(() => {
        if (!this.#over) this.#attemptResume();
      });
      return;
    }
    this.#options.open().then(
      ({ grant, ticket, streamPath }) => {
        // Nobody uses this ticket, so it ends by itself.
        if (this.#over) return;
        this.#grant = { id: grant.id, path: streamPath };
        this.#connect({ ticket, flow: '1' });
        window.addEventListener('online', this.#online);
      },
      (error: unknown) => {
        this.#end({ title: this.#texts.notOpened, explanation: errorMessage(error) });
      },
    );
  }

  type(text: string): void {
    if (this.#over) return;
    const bytes = encoder.encode(text);
    // Before the shell is there as well: a person starts to type as soon as they see a cursor.
    if (this.#isWaiting()) {
      this.#typedAhead += bytes.length;
      if (this.#typedAhead > TYPED_AHEAD_BYTES) return;
    }
    this.send(bytes);
  }

  /** Bytes of which none may be missing. They are kept until the platform has them. */
  send(bytes: Uint8Array<ArrayBuffer>): void {
    if (this.#over) return;
    const away = this.#isWaiting();
    for (let from = 0; from < bytes.length; from += PIECE_BYTES) {
      const piece = bytes.subarray(from, from + PIECE_BYTES);
      if (away || this.#resumeKey !== undefined) this.#unconfirmed.push(piece);
      if (!away) this.#socket?.send(piece);
    }
  }

  resize(size: { cols: number; rows: number }): void {
    this.#size = size;
    if (this.#joined) this.#tell({ type: 'resize', ...size });
  }

  /** Somebody is at the desktop. */
  active(): void {
    this.#tell({ type: 'active' });
  }

  /** Takes the browser of a desktop from the agent, or gives it back. */
  hold(held: boolean): void {
    this.#tell({ type: 'hold', held });
  }

  /** The person leaves. The shell ends. */
  close(): void {
    // Without a connection the api would keep the shell for a while.
    if (this.#lostAt !== undefined && this.#grant && !this.#over) this.#options.abandon(this.#grant.id);
    if (!this.#over) this.#options.onKept?.(null);
    this.#finish();
  }

  /** The page goes away, and the shell goes on for some minutes. */
  detach(): void {
    if (this.#over) return;
    if (this.#resumeKey === undefined) this.close();
    else this.#finish(DEAD);
  }

  #finish(code?: number): void {
    this.#over = true;
    clearInterval(this.#timer);
    clearTimeout(this.#retry);
    window.removeEventListener('online', this.#online);
    this.#socket?.close(code);
  }

  #end(text: EndText, reason?: AccessEndReason): void {
    if (this.#over) return;
    this.#options.onKept?.(null);
    this.#finish();
    this.#options.onState({ status: 'ended', ...text, ...(reason && { reason }) });
  }

  #tell(frame: AccessClientFrame): void {
    if (this.#lostAt === undefined && this.#socket?.readyState === OPEN) {
      this.#socket.send(JSON.stringify(frame));
    }
  }

  #connect(query: Record<string, string>): void {
    if (!this.#grant) return;
    const socket = this.#options.openSocket(withQuery(this.#grant.path, query));
    socket.binaryType = 'arraybuffer';
    this.#socket = socket;
    const isCurrent = () => !this.#over && this.#socket === socket;
    socket.addEventListener('message', (event) => {
      if (!isCurrent()) return;
      const { data } = event as MessageEvent<string | ArrayBuffer>;
      if (typeof data === 'string') this.#hear(data);
      else this.#receive(new Uint8Array(data));
    });
    socket.addEventListener('close', (event) => {
      if (!isCurrent()) return;
      if ((event as CloseEvent).code === TAKEN_OVER) this.#end(ELSEWHERE);
      else this.#lost();
    });
  }

  #receive(data: Uint8Array): void {
    this.#received += data.length;
    this.#options.onOutput(data, () => {
      this.#drawn += data.length;
      if (this.#resumeKey === undefined || this.#drawn - this.#acknowledged < TERMINAL_ACK_BYTES) return;
      this.#acknowledged = this.#drawn;
      this.#tell({ type: 'ack', bytes: this.#drawn });
    });
  }

  #hear(data: string): void {
    const frame = AccessServerFrame.safeParse(JSON.parse(data)).data;
    if (frame?.type === 'ended') this.#end(this.#texts.ended(frame.reason, frame.problem), frame.reason);
    else if (frame?.type === 'preparing') this.#options.onPreparing?.(frame.step);
    else if (frame?.type === 'pong') this.#measure(frame);
    else if (frame?.type === 'ready') {
      const first = !this.#joined;
      this.#joined = true;
      this.#lostAt = undefined;
      this.#attempts = 0;
      this.#typedAhead = 0;
      this.#resumeKey = frame.flow?.resumeKey;
      if (this.#size) this.#tell({ type: 'resize', ...this.#size });
      if (!frame.flow) {
        for (const piece of this.#unconfirmed.splice(0)) this.#socket?.send(piece);
      } else {
        const { from, received, resumeKey } = frame.flow;
        if (this.#grant) {
          this.#options.onKept?.({ grantId: this.#grant.id, path: this.#grant.path, resumeKey });
        }
        if (from !== undefined) {
          this.#replay = false;
          this.#received = this.#drawn = this.#acknowledged = from;
        }
        // What an earlier page sent is not among what this one keeps.
        if (first) this.#confirmed = received;
        this.#confirm(received);
        for (const piece of this.#unconfirmed) this.#socket?.send(piece);
        clearInterval(this.#timer);
        this.#timer = setInterval(() => {
          this.#probe();
        }, PING_MS);
        this.#ping = undefined;
        this.#probe();
      }
      this.#options.onState({ status: 'connected' });
    }
  }

  /** The api has that much of the input. */
  #confirm(bytes: number): void {
    while (this.#confirmed < bytes) {
      const oldest = this.#unconfirmed.shift();
      if (!oldest) break;
      const rest = oldest.subarray(bytes - this.#confirmed);
      if (rest.length > 0) this.#unconfirmed.unshift(rest);
      this.#confirmed += oldest.length - rest.length;
    }
  }

  #probe(): void {
    const now = performance.now();
    if (this.#ping === undefined) {
      this.#ping = { id: ++this.#pings, at: now };
      this.#tell({ type: 'ping', id: this.#ping.id });
    } else if (now - this.#ping.at >= SILENCE_MS) {
      this.#lost();
    }
  }

  #measure({ id, received, machineMs, parts }: Extract<AccessServerFrame, { type: 'pong' }>): void {
    this.#confirm(received);
    if (this.#ping?.id !== id) return;
    const platformMs = performance.now() - this.#ping.at;
    this.#ping = undefined;
    // The first answer comes before the platform knows its part.
    if (machineMs === null) {
      setTimeout(() => {
        if (this.#ping === undefined && !this.#over) this.#probe();
      }, 500);
    }
    this.#options.onLatency({ totalMs: platformMs + (machineMs ?? 0), machineMs, parts: parts ?? null });
  }

  #online = (): void => {
    if (this.#lostAt === undefined) return;
    this.#attempts = 0;
    this.#comeBack(0);
  };

  /** The connection is gone, with or without a word. */
  #lost(): void {
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close(DEAD);
    clearInterval(this.#timer);
    if (this.#lostAt === undefined) {
      this.#lostAt = performance.now();
      if (this.#resumeKey !== undefined) this.#options.onState({ status: 'reconnecting' });
      this.#comeBack(0);
      return;
    }
    // The last attempt failed.
    const delay = Math.min(RETRY_MS.longest, RETRY_MS.first * 2 ** this.#attempts++);
    this.#comeBack(delay * (0.75 + Math.random() / 2));
  }

  #comeBack(delayMs: number): void {
    clearTimeout(this.#retry);
    this.#retry = setTimeout(() => {
      void this.#tryAgain();
    }, delayMs);
  }

  async #tryAgain(): Promise<void> {
    const { endReason } = this.#options;
    if (this.#over || !this.#grant || this.#lostAt === undefined) return;
    const first = this.#attempts === 0;
    const waitedMs = performance.now() - this.#lostAt;
    if (this.#resumeKey !== undefined && first) {
      this.#attemptResume();
      return;
    }
    // Refused, or still no network. The grant may know that it is over.
    let reason: AccessEndReason | null | undefined;
    try {
      reason = await endReason(this.#grant.id);
    } catch {
      reason = undefined;
    }
    if (!this.#isAway()) return;
    if (reason) this.#end(this.#texts.ended(reason), reason);
    else if (this.#resumeKey === undefined || waitedMs > COME_BACK_MS) this.#end(this.#texts.lost);
    else this.#attemptResume();
  }

  /** What is sent now goes later. */
  #isWaiting(): boolean {
    return !this.#joined || this.#lostAt !== undefined;
  }

  #isAway(): boolean {
    return !this.#over && this.#lostAt !== undefined;
  }

  #attemptResume(): void {
    if (this.#resumeKey === undefined) return;
    this.#connect({
      resume: this.#resumeKey,
      ...(this.#replay ? { replay: '1' } : { from: String(this.#received) }),
    });
    // A connection that is never made does not say so for a long time.
    const socket = this.#socket;
    clearTimeout(this.#retry);
    this.#retry = setTimeout(() => {
      if (this.#socket === socket && this.#lostAt !== undefined) this.#lost();
    }, SILENCE_MS);
  }
}
