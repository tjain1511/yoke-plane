import {
  AccessClientFrame,
  type AccessEndReason,
  type AccessMachineCommand,
  AccessMachineFrame,
  type AccessServerFrame,
  DESKTOP_WINDOW_BYTES,
  type DesktopProblem,
  TERMINAL_ACK_BYTES,
  TERMINAL_WINDOW_BYTES,
} from '@yoke/contracts';
import { hashToken, newToken, type StoredGrant, type TenantScope, tokenMatches } from '@yoke/db';
import { type Clock, DESKTOP_ACTIVITY_MS, isTerminalReply } from '@yoke/domain';
import type { FastifyBaseLogger } from 'fastify';
import { type RawData, WebSocket } from 'ws';
import type { Timings } from '../dependencies.ts';
import type { Standing } from './policy.ts';

/** Bytes waiting for one side before the other side is no longer read, and is read again. */
const HIGH_WATER = 1024 * 1024;
const LOW_WATER = 256 * 1024;
/** Probes without an answer before a side counts as gone. A side that is stuck answers late. */
const MAX_MISSED_PROBES = 6;
/** How long a side may take to answer a close before its connection is dropped. */
const CLOSE_GRACE_MS = 1_000;

/** How a browser closes a connection that it no longer wants. With other codes the connection broke. */
const GOODBYES = [1000, 1001, 1005];

/** The part of a WebSocket that a relay uses. The near end of a page's connection has it too. */
export interface AccessEnd {
  readonly readyState: number;
  readonly isPaused: boolean;
  readonly bufferedAmount: number;
  pause: () => void;
  resume: () => void;
  ping: () => void;
  send(data: string): void;
  send(data: Buffer, options: { binary: true }, sent: () => void): void;
  close: (code: number) => void;
  terminate: () => void;
  on(event: 'message', listener: (data: RawData, isBinary: boolean) => void): unknown;
  on(event: 'pong', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'close', listener: (code: number) => void): unknown;
}

export interface RelayOptions {
  tenant: TenantScope;
  grant: StoredGrant;
  /** The IDs whose change can end it: its own, and those of its session, sign-in and organization. */
  dependsOn: ReadonlySet<string>;
  browser: AccessEnd;
  /** It says how much it drew, and may come back when it loses its connection. */
  flows?: boolean;
  clock: Clock;
  timings: Timings;
  idleTimeoutMs: number;
  log: FastifyBaseLogger;
  check: () => Promise<Standing>;
  /** Somebody typed, or had the desktop open, last at this time. */
  onActivity: (at: Date) => Promise<void>;
  onConnected: () => Promise<void>;
  /** Both sides are cut. Called once. */
  onEnded: (reason: AccessEndReason, bytes: { toMachine: number; fromMachine: number }) => Promise<void>;
}

/** What is known about a browser that says how much it drew. */
interface Flow {
  /** Output that it has not acknowledged, the oldest first: what it gets again after a break. */
  readonly kept: Buffer[];
  /** Output before that. */
  drawn: number;
  /** Hashes of the keys it may come back with. */
  keys: string[];
  /** While it is away. */
  givesUp?: NodeJS.Timeout;
}

/**
 * Joins the browser's socket and the machine's for one grant, and is the only place where they meet:
 * once `end` was called, nothing passes any more. It never looks at the bytes, except to tell keys
 * from what a terminal answers by itself.
 */
export class AccessRelay {
  readonly #options: RelayOptions;
  readonly #timers: NodeJS.Timeout[];
  #connectLimit: NodeJS.Timeout;
  readonly #missed = new WeakMap<AccessEnd, number>();
  #browser: AccessEnd | undefined;
  readonly #flow: Flow | undefined;
  #machine: WebSocket | undefined;
  /** The machine keeps to a window, and has to be told what was drawn. */
  #machineFlows = false;
  #toldMachine = 0;
  #machinePingAt: number | undefined;
  #machineMs: number | null = null;
  #connected = false;
  #reason: AccessEndReason | undefined;
  #toMachine = 0;
  #fromMachine = 0;
  #movedAt = performance.now();
  #verifiedAt = performance.now();
  #typedAt: Date | undefined;
  /** When somebody last used the desktop, or opened it. */
  #usedAt = performance.now();
  #saidOpenAt: number | undefined;
  #desktopIdleMs = Infinity;
  #problem: DesktopProblem | undefined;
  #checkDue = false;
  #checking = false;
  /** Resolves when the end was recorded. */
  readonly ended: Promise<void>;
  #resolveEnded!: () => void;

  constructor(options: RelayOptions) {
    this.#options = options;
    const { browser, grant, clock, timings, flows = false } = options;
    if (flows && (grant.kind === 'terminal' || grant.kind === 'desktop'))
      this.#flow = { kept: [], drawn: 0, keys: [] };
    this.ended = new Promise((resolve) => {
      this.#resolveEnded = resolve;
    });
    this.#connectLimit = this.#limitConnecting(timings.accessConnectMs);
    this.#timers = [
      setTimeout(
        () => {
          this.end('expired');
        },
        Math.max(0, grant.expiresAt.getTime() - clock.now().getTime()),
      ),
      setInterval(() => {
        this.#tick();
      }, timings.accessCheckMs),
      setInterval(() => {
        this.#probe();
      }, timings.accessProbeMs),
    ];
    this.#attachBrowser(browser);
    // Nothing is taken from the browser before there is somewhere to send it.
    browser.pause();
    this.recheck();
  }

  #limitConnecting(ms: number): NodeJS.Timeout {
    return setTimeout(() => {
      if (!this.#connected) this.end('machine_unreachable');
    }, ms);
  }

  #attachBrowser(browser: AccessEnd): void {
    this.#browser = browser;
    this.#missed.set(browser, 0);
    this.#watch(browser, (code) => {
      // Another one took its place.
      if (this.#browser !== browser) return;
      if (this.#flow && this.#connected && !GOODBYES.includes(code)) this.#browserLost(this.#flow);
      else this.end('closed');
    });
    browser.on('message', (data, isBinary) => {
      if (this.#reason !== undefined || this.#browser !== browser) return;
      // It has the new key, so the one before it is of no use any more.
      this.#flow?.keys.splice(1);
      this.#fromBrowser(data as Buffer, isBinary, browser);
    });
  }

  /** The shell stays for a while. It is held up as soon as the window is full. */
  #browserLost(flow: Flow): void {
    this.#browser = undefined;
    this.#options.log.info('the browser of a terminal lost its connection');
    flow.givesUp = setTimeout(() => {
      this.end('closed');
    }, this.#options.timings.accessResumeMs);
  }

  /** Whether a browser with this key may take the place of the one before it. */
  mayResume(
    { sessionId, webSessionId }: { sessionId: string; webSessionId: string },
    { resume, from }: { resume: string; from: number },
  ): boolean {
    const { grant } = this.#options;
    return (
      this.#isOpen() &&
      this.#connected &&
      this.#flow !== undefined &&
      grant.sessionId === sessionId &&
      grant.webSessionId === webSessionId &&
      this.#flow.keys.some((hash) => tokenMatches(resume, hash)) &&
      from >= this.#flow.drawn &&
      from <= this.#fromMachine
    );
  }

  /** Goes on with a new connection of the browser, after the output that it has. */
  resume(browser: AccessEnd, from: number): void {
    const flow = this.#flow;
    if (!flow || !this.#isOpen()) {
      browser.terminate();
      return;
    }
    clearTimeout(flow.givesUp);
    // The api may notice only later that it is dead.
    const before = this.#browser;
    this.#attachBrowser(browser);
    before?.terminate();
    this.#options.log.info('the browser of a terminal came back');
    this.#drawn(flow, from);
    this.#sayReady();
    for (const data of flow.kept) browser.send(data, { binary: true }, () => undefined);
    // Rights may have changed meanwhile.
    this.recheck();
  }

  #sayReady(): void {
    const { grant } = this.#options;
    const frame: AccessServerFrame = { type: 'ready', expiresAt: grant.expiresAt.toISOString() };
    if (this.#flow) {
      const resumeKey = newToken();
      // The one before stays good until the browser shows that it got this one.
      this.#flow.keys = [hashToken(resumeKey), ...this.#flow.keys.slice(0, 1)];
      frame.flow = { resumeKey, received: this.#toMachine };
    }
    this.#tell(frame);
  }

  /** The browser drew that much, in all. */
  #drawn(flow: Flow, bytes: number): void {
    if (bytes > this.#fromMachine) return;
    while (flow.drawn < bytes) {
      const oldest = flow.kept.shift();
      if (!oldest) break;
      const rest = oldest.subarray(bytes - flow.drawn);
      if (rest.length > 0) flow.kept.unshift(rest);
      flow.drawn += oldest.length - rest.length;
    }
    this.#tellMachineDrawn(flow.drawn);
    if (this.#machine?.isPaused && !this.#isWindowFull(flow)) this.#machine.resume();
  }

  /** Older machines know no window and are held up here. So is one that does not keep to it. */
  #isWindowFull(flow: Flow): boolean {
    const window = this.#isDesktop ? DESKTOP_WINDOW_BYTES : TERMINAL_WINDOW_BYTES;
    return this.#fromMachine - flow.drawn >= window * (this.#machineFlows ? 2 : 1);
  }

  #tellMachineDrawn(bytes: number): void {
    if (!this.#machineFlows || bytes - this.#toldMachine < TERMINAL_ACK_BYTES) return;
    this.#toldMachine = bytes;
    const command: AccessMachineCommand = { type: 'ack', bytes };
    if (this.#machine?.readyState === WebSocket.OPEN) this.#machine.send(JSON.stringify(command));
  }

  get #isDesktop(): boolean {
    return this.#options.grant.kind === 'desktop';
  }

  get dependsOn(): ReadonlySet<string> {
    return this.#options.dependsOn;
  }
  get tenant(): TenantScope {
    return this.#options.tenant;
  }
  get waitsForMachine(): boolean {
    return this.#machine === undefined && this.#reason === undefined;
  }

  attachMachine(machine: WebSocket): void {
    if (!this.waitsForMachine) {
      machine.terminate();
      return;
    }
    this.#machine = machine;
    // The machine closes normally when the shell or the connection to the port ended.
    this.#watch(machine, (code) => {
      this.end(code === 1000 && this.#connected ? 'closed' : 'machine_unreachable');
    });
    machine.on('message', (data, isBinary) => {
      if (this.#reason === undefined) this.#fromMachineSide(data as Buffer, isBinary);
    });
  }

  /** Something it depends on may have changed. */
  recheck(): void {
    this.#checkDue = true;
    if (!this.#checking) void this.#check();
  }

  /** Cuts both sides now. The first reason counts. */
  end(reason: AccessEndReason): void {
    if (this.#reason !== undefined) return;
    this.#reason = reason;
    for (const timer of this.#timers) clearTimeout(timer);
    clearTimeout(this.#connectLimit);
    clearTimeout(this.#flow?.givesUp);
    const { log, onEnded } = this.#options;
    this.#tell({ type: 'ended', reason, ...(this.#problem && { problem: this.#problem }) });
    // What the shell said last still reaches the browser. After a cut, a long queue is dropped.
    if (this.#browser) hangUp(this.#browser, { flush: reason === 'closed' });
    if (this.#machine) hangUp(this.#machine, { flush: false });
    const bytes = { toMachine: this.#toMachine, fromMachine: this.#fromMachine };
    onEnded(reason, bytes)
      .catch((error: unknown) => {
        log.error({ err: error }, 'could not record the end of an access grant');
      })
      .finally(this.#resolveEnded);
  }

  #tell(frame: AccessServerFrame): void {
    if (this.#browser?.readyState === WebSocket.OPEN) this.#browser.send(JSON.stringify(frame));
  }

  #watch(socket: AccessEnd, closed: (code: number) => void): void {
    socket.on('pong', () => {
      this.#missed.set(socket, 0);
      if (socket !== this.#machine || this.#machinePingAt === undefined) return;
      this.#machineMs = performance.now() - this.#machinePingAt;
      this.#machinePingAt = undefined;
    });
    // `close` always follows.
    socket.on('error', (error) => {
      this.#options.log.info({ err: error }, 'access connection error');
    });
    socket.on('close', closed);
  }

  #fromBrowser(data: Buffer, isBinary: boolean, browser: AccessEnd): void {
    const machine = this.#machine;
    if (!machine) return;
    if (isBinary) {
      // While a desktop is prepared, the browser is read only to notice that it leaves.
      if (!this.#connected) return;
      this.#toMachine += data.length;
      if (this.#options.grant.kind === 'terminal' && !isTerminalReply(data.toString('latin1', 0, 300))) {
        this.#typedAt = this.#options.clock.now();
      }
      this.#pass(data, browser, machine);
      return;
    }
    const frame = parse(AccessClientFrame, data);
    // By its problem only: the content is the user's.
    if (!frame) this.#options.log.info('ignored a control frame of a browser');
    else if (frame.type === 'close') this.end('closed');
    else if (frame.type === 'resize') machine.send(JSON.stringify(frame));
    else if (frame.type === 'active') this.#usedAt = performance.now();
    else if (frame.type === 'ping') {
      this.#tell({ type: 'pong', id: frame.id, received: this.#toMachine, machineMs: this.#machineMs });
      this.#pingMachine();
    } else if (this.#flow) this.#drawn(this.#flow, frame.bytes);
  }

  #fromMachineSide(data: Buffer, isBinary: boolean): void {
    const { onConnected, log } = this.#options;
    const machine = this.#machine;
    if (!machine) return;
    if (isBinary && this.#connected) {
      this.#fromMachine += data.length;
      if (this.#flow) this.#keepAndPass(data, machine, this.#flow);
      else if (this.#browser) this.#pass(data, machine, this.#browser);
      return;
    }
    const frame = isBinary ? undefined : parse(AccessMachineFrame, data);
    if (frame?.type === 'failed') {
      this.#problem = frame.problem;
      this.end('refused_by_machine');
    } else if (frame?.type === 'preparing' && this.#isDesktop && !this.#connected) {
      clearTimeout(this.#connectLimit);
      this.#connectLimit = this.#limitConnecting(this.#options.timings.accessPrepareMs);
      this.#tell(frame);
      this.#browser?.resume();
    } else if (frame?.type === 'opened' && !this.#connected) {
      this.#connected = true;
      this.#machineFlows = frame.flow ?? false;
      this.#movedAt = performance.now();
      this.#usedAt = performance.now();
      this.#sayReady();
      this.#browser?.resume();
      this.#pingMachine();
      onConnected().catch((error: unknown) => {
        // Access that cannot be recorded is not given.
        log.error({ err: error }, 'could not record an access connection');
        this.end('platform_unavailable');
      });
    } else {
      this.end('machine_unreachable');
    }
  }

  /** The window takes the place of the high-water mark: no buffer ever holds more than that. */
  #keepAndPass(data: Buffer, machine: WebSocket, flow: Flow): void {
    this.#movedAt = performance.now();
    flow.kept.push(data);
    if (this.#isWindowFull(flow)) {
      machine.pause();
      // An answer that has to wait here says nothing about the distance.
      this.#machinePingAt = undefined;
    }
    this.#browser?.send(data, { binary: true }, () => undefined);
  }

  /** Reads no more from one side while the other does not keep up. */
  #pass(data: Buffer, from: AccessEnd, to: AccessEnd): void {
    this.#movedAt = performance.now();
    to.send(data, { binary: true }, () => {
      if (from.isPaused && to.bufferedAmount <= LOW_WATER) from.resume();
      // An older web app does not say what it drew. What left the api counts instead.
      if (from === this.#machine) this.#tellMachineDrawn(this.#fromMachine - to.bufferedAmount);
    });
    if (to.bufferedAmount > HIGH_WATER) from.pause();
  }

  #tick(): void {
    const { idleTimeoutMs, timings } = this.#options;
    const now = performance.now();
    // Even an unused desktop moves, and so does its clock.
    const isIdle = this.#isDesktop
      ? now - this.#usedAt > this.#desktopIdleMs
      : now - this.#movedAt > idleTimeoutMs;
    if (this.#connected && isIdle) this.end('idle');
    // Access that cannot be checked any more, for example because the database is away, is not kept.
    else if (now - this.#verifiedAt > timings.accessCheckMs * 5) this.end('platform_unavailable');
    else this.recheck();
  }

  #probe(): void {
    for (const socket of [this.#browser, this.#machine]) {
      if (!socket) continue;
      // The answer of a side that is not read now cannot arrive.
      const missed = socket.isPaused ? 0 : (this.#missed.get(socket) ?? 0);
      if (missed >= MAX_MISSED_PROBES) {
        if (socket === this.#machine) this.end('machine_unreachable');
        else if (this.#flow) socket.terminate();
        else this.end('closed');
        return;
      }
      this.#missed.set(socket, missed + 1);
      if (socket === this.#machine) this.#pingMachine();
      else if (socket.readyState === WebSocket.OPEN) socket.ping();
    }
  }

  /** Also measures how far away it is. The answer to an earlier one may still be on its way. */
  #pingMachine(): void {
    if (this.#machine?.readyState !== WebSocket.OPEN) return;
    this.#machinePingAt ??= performance.now();
    this.#machine.ping();
  }

  async #check(): Promise<void> {
    this.#checking = true;
    const { check, onActivity, log } = this.#options;
    while (this.#checkDue && this.#isOpen()) {
      this.#checkDue = false;
      try {
        const { end, inputIsActivity, desktopIdleMs = Infinity } = await check();
        this.#verifiedAt = performance.now();
        this.#desktopIdleMs = desktopIdleMs;
        if (end) {
          this.end(end);
          break;
        }
        const typedAt = this.#isDesktop ? this.#openNow() : this.#typedAt;
        this.#typedAt = undefined;
        if (typedAt && inputIsActivity) await onActivity(typedAt);
      } catch (error) {
        // The next one tries again, until too much time has passed.
        log.warn({ err: error }, 'could not check an access grant');
      }
    }
    this.#checking = false;
  }

  /** Now, while somebody has the desktop open, and not more often than it matters. */
  #openNow(): Date | undefined {
    const now = performance.now();
    if (!this.#connected || !this.#browser) return undefined;
    if (this.#saidOpenAt !== undefined && now - this.#saidOpenAt < DESKTOP_ACTIVITY_MS) return undefined;
    this.#saidOpenAt = now;
    return this.#options.clock.now();
  }

  /** Changes while `#check` awaits, which the compiler cannot see through the field itself. */
  #isOpen(): boolean {
    return this.#reason === undefined;
  }
}

function hangUp(socket: AccessEnd, { flush }: { flush: boolean }): void {
  // A paused socket would never see the answer to its close.
  if (socket.isPaused) socket.resume();
  if (!flush && socket.bufferedAmount > LOW_WATER) {
    socket.terminate();
    return;
  }
  socket.close(1000);
  setTimeout(
    () => {
      socket.terminate();
    },
    flush ? CLOSE_GRACE_MS * 5 : CLOSE_GRACE_MS,
  ).unref();
}

function parse<T>(
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
  data: RawData,
): T | undefined {
  try {
    const result = schema.safeParse(JSON.parse((data as Buffer).toString()));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}
