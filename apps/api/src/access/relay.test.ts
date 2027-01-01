import { EventEmitter } from 'node:events';
import { type AccessEndReason, DESKTOP_WINDOW_BYTES, TERMINAL_WINDOW_BYTES } from '@yoke/contracts';
import type { StoredGrant } from '@yoke/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { DEFAULT_TIMINGS } from '../dependencies.ts';
import type { Standing } from './policy.ts';
import { AccessRelay } from './relay.ts';

const START = new Date('2026-01-01T00:00:00Z');
const MIB = 1024 * 1024;
const HOLDER = { sessionId: 'session', webSessionId: 'sign-in' };

/** A socket whose other side answers and drains only when the test says so. */
class FakeSocket extends EventEmitter {
  readyState = 1;
  isPaused = false;
  bufferedAmount = 0;
  answersPings = true;
  /** Probes without an answer yet. */
  readonly probes: Buffer[] = [];
  readonly sent: (string | Buffer)[] = [];
  readonly #drained: (() => void)[] = [];
  pause() {
    this.isPaused = true;
  }
  resume() {
    this.isPaused = false;
  }
  send(data: string | Buffer, _options?: unknown, done?: () => void) {
    this.sent.push(data);
    this.bufferedAmount += data.length;
    if (done) this.#drained.push(done);
  }
  drain() {
    this.bufferedAmount = 0;
    for (const done of this.#drained.splice(0)) done();
  }
  ping(data: string) {
    if (this.answersPings) this.emit('pong', Buffer.from(data));
    else this.probes.push(Buffer.from(data));
  }
  close() {
    this.readyState = 3;
    this.emit('close', 1000);
  }
  terminate() {
    this.readyState = 3;
    this.emit('close', 1006);
  }
  receive(data: string | Buffer) {
    this.emit('message', Buffer.from(data), typeof data !== 'string');
  }
  get text() {
    return this.sent.filter((data) => typeof data !== 'string').join('');
  }
  get frames(): unknown[] {
    return this.sent.flatMap((data) => (typeof data === 'string' ? [JSON.parse(data) as unknown] : []));
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

function setUp({
  kind = 'terminal',
  flows = false,
  idleTimeoutMs = 60_000,
  check = () => Promise.resolve({ end: null, inputIsActivity: true }),
  parentGrantId = null,
  viewOnly = false,
  record = () => Promise.resolve(),
  onConnected = () => Promise.resolve(),
}: {
  kind?: 'terminal' | 'port' | 'desktop';
  flows?: boolean;
  idleTimeoutMs?: number;
  check?: () => Promise<Standing>;
  parentGrantId?: string | null;
  viewOnly?: boolean;
  /** Writes the end into the audit log. */
  record?: () => Promise<void>;
  onConnected?: () => Promise<void>;
} = {}) {
  const browser = new FakeSocket();
  const machine = new FakeSocket();
  const ends: { reason: AccessEndReason; bytes: { toMachine: number; fromMachine: number } }[] = [];
  const typed: Date[] = [];
  const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const relay = new AccessRelay({
    tenant: { organizationId: 'org' },
    grant: {
      ...{ id: 'grant', kind, ...HOLDER, parentGrantId, viewOnly },
      expiresAt: new Date(START.getTime() + 3_600_000),
    } as StoredGrant,
    dependsOn: new Set(['grant']),
    browser,
    flows,
    clock: { now: () => new Date() },
    timings: DEFAULT_TIMINGS,
    idleTimeoutMs,
    log: quiet as never,
    check,
    onActivity: (at) => {
      typed.push(at);
      return Promise.resolve();
    },
    onConnected,
    onEnded: (reason, bytes) => {
      ends.push({ reason, bytes });
      return record();
    },
  });
  const join = async (opened = '{"type":"opened"}') => {
    relay.attachMachine(machine as unknown as WebSocket);
    machine.receive(opened);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { relay, browser, machine, ends, typed, join };
}

describe('AccessRelay', () => {
  it('takes nothing from the browser before the machine is there, and gives up in time', async () => {
    const { browser, ends } = setUp();
    expect(browser.isPaused).toBe(true);
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessConnectMs);
    expect(ends).toEqual([{ reason: 'machine_unreachable', bytes: { toMachine: 0, fromMachine: 0 } }]);
    expect(browser.frames).toEqual([{ type: 'ended', reason: 'machine_unreachable' }]);
  });

  it('passes nothing after its end and counts what it passed before', async () => {
    const { relay, browser, machine, ends, join } = setUp();
    await join();
    expect(browser.isPaused).toBe(false);
    browser.receive(Buffer.from('ls'));
    machine.receive(Buffer.from('file'));
    relay.end('ended_by_admin');
    browser.receive(Buffer.from('rm'));
    machine.receive(Buffer.from('more'));
    relay.end('expired');
    await relay.ended;
    expect(machine.text).toBe('ls');
    expect(browser.text).toBe('file');
    expect([browser.readyState, machine.readyState]).toEqual([3, 3]);
    expect(ends).toEqual([{ reason: 'ended_by_admin', bytes: { toMachine: 2, fromMachine: 4 } }]);
  });

  it('lets only who uses a desktop take the browser of it', async () => {
    const hold = '{"type":"hold","held":true}';
    for (const [options, passes] of [
      [{ kind: 'desktop' }, true],
      [{ kind: 'desktop', viewOnly: true }, false],
      [{ kind: 'terminal' }, false],
    ] as const) {
      const { relay, browser, machine, join } = setUp(options);
      await join();
      browser.receive(hold);
      expect(machine.frames.some((frame) => (frame as { type: string }).type === 'hold')).toBe(passes);
      relay.end('closed');
    }
  });

  it('passes nothing before the connection is written down, and then all of it', async () => {
    let written: () => void = () => undefined;
    const { browser, machine, ends, join } = setUp({
      onConnected: () => new Promise((resolve) => (written = resolve)),
    });
    await join();
    expect(machine.isPaused).toBe(true);
    // All of this may have come with one packet.
    machine.receive(Buffer.from('output'));
    machine.receive('{"type":"exit","code":0,"signal":null}');
    machine.close();
    expect([browser.sent, browser.isPaused, ends]).toEqual([[], true, []]);
    written();
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.text).toBe('output');
    const types = browser.frames.map((frame) => (frame as { type: string }).type);
    expect(types).toEqual(['ready', 'exit', 'ended']);
    expect(ends).toEqual([{ reason: 'closed', bytes: { toMachine: 0, fromMachine: 6 } }]);
  });

  it('gives no access that cannot be written down', async () => {
    const { browser, machine, ends, join } = setUp({
      onConnected: () => Promise.reject(new Error('the database is away')),
    });
    await join();
    machine.receive(Buffer.from('output'));
    expect(browser.frames).toEqual([{ type: 'ended', reason: 'platform_unavailable' }]);
    expect(browser.text).toBe('');
    expect(ends).toHaveLength(1);
  });

  it('tells the browser of its end when that is written down', async () => {
    let written: () => void = () => undefined;
    const record = () => new Promise<void>((resolve) => (written = resolve));
    const { relay, browser, machine, join } = setUp({ record });
    await join();
    relay.end('ended_by_admin');
    // The machine is cut, and nothing passes.
    expect(machine.readyState).toBe(3);
    browser.receive(Buffer.from('rm'));
    await vi.advanceTimersByTimeAsync(100);
    expect(machine.text).toBe('');
    expect(browser.readyState).toBe(1);
    expect(browser.frames.at(-1)).toMatchObject({ type: 'ready' });
    written();
    await relay.ended;
    expect(browser.frames.at(-1)).toEqual({ type: 'ended', reason: 'ended_by_admin' });
    expect(browser.readyState).toBe(3);
  });

  it('does not wait for that forever, nor for one connection of many', async () => {
    const record = () => new Promise<void>(() => undefined);
    const slow = setUp({ record });
    await slow.join();
    slow.relay.end('expired');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(slow.browser.frames.at(-1)).toEqual({ type: 'ended', reason: 'expired' });
    const page = setUp({ kind: 'port', parentGrantId: 'page', record });
    await page.join();
    page.relay.end('closed');
    expect(page.browser.readyState).toBe(3);
  });

  it('stops reading one side while the other does not keep up', async () => {
    const { browser, machine, join } = setUp();
    await join();
    machine.receive(Buffer.alloc(MIB));
    expect(machine.isPaused).toBe(true);
    expect(browser.isPaused).toBe(false);
    browser.drain();
    expect(machine.isPaused).toBe(false);
  });

  it('ends when it could not be checked for a while', async () => {
    const { ends, join } = setUp({ check: () => Promise.reject(new Error('the database is away')) });
    await join();
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessCheckMs * 4);
    expect(ends).toEqual([]);
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessCheckMs * 2);
    expect(ends[0]?.reason).toBe('platform_unavailable');
  });

  it('ends when a check never comes back', async () => {
    const { ends, join } = setUp({ check: () => new Promise(() => undefined) });
    await join();
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessCheckMs * 6);
    expect(ends[0]?.reason).toBe('platform_unavailable');
  });

  it('ends when nothing moved for the idle timeout', async () => {
    const { machine, ends, join } = setUp();
    await join();
    await vi.advanceTimersByTimeAsync(50_000);
    machine.receive(Buffer.from('x'));
    await vi.advanceTimersByTimeAsync(50_000);
    expect(ends).toEqual([]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(ends[0]?.reason).toBe('idle');
  });

  it('notices a side that no longer answers, unless it is only not read', async () => {
    const { machine, browser, ends, join } = setUp();
    await join();
    machine.answersPings = false;
    machine.pause();
    const keepBusy = setInterval(() => {
      browser.receive(Buffer.from('x'));
    }, 1_000);
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessProbeMs * 10);
    expect(ends).toEqual([]);
    machine.resume();
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessProbeMs * 8);
    clearInterval(keepBusy);
    expect(ends[0]?.reason).toBe('machine_unreachable');
  });

  it('counts typing as activity, not the terminal, its output or an open socket', async () => {
    const { machine, browser, typed, join } = setUp();
    await join();
    machine.receive(Buffer.from('output'));
    browser.receive(Buffer.from('\x1b[1;1R'));
    browser.receive(JSON.stringify({ type: 'resize', cols: 80, rows: 24 }));
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessCheckMs * 2);
    expect(typed).toEqual([]);
    const at = new Date();
    browser.receive(Buffer.from('l'));
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessCheckMs * 2);
    expect(typed).toEqual([at]);
    expect(machine.frames).toEqual([{ type: 'resize', cols: 80, rows: 24 }]);
  });

  it('judges what was typed by the settings of a check that began after it', async () => {
    const answers: ((standing: Standing) => void)[] = [];
    const { relay, browser, typed, join } = setUp({
      check: () => new Promise((resolve) => answers.push(resolve)),
    });
    await join();
    // This check has read the settings already. Then they change, and somebody types.
    relay.recheck();
    browser.receive(Buffer.from('x'));
    answers[0]?.({ end: null, inputIsActivity: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(typed).toEqual([]);
    answers[1]?.({ end: null, inputIsActivity: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(typed).toEqual([]);
  });

  it('forgets nothing that was typed when a check fails', async () => {
    let works = false;
    const { browser, typed, join } = setUp({
      check: () =>
        works ? Promise.resolve({ end: null, inputIsActivity: true }) : Promise.reject(new Error('away')),
    });
    await join();
    const at = new Date();
    browser.receive(Buffer.from('l'));
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessCheckMs * 2);
    works = true;
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessCheckMs);
    expect(typed).toEqual([at]);
  });
});

describe('a terminal whose browser says what it drew', () => {
  const FLOWS = '{"type":"opened","flow":true}';
  const keyOf = (browser: FakeSocket): string =>
    browser.frames
      .flatMap((frame) => {
        const { type, flow } = frame as { type: string; flow?: { resumeKey: string } };
        return type === 'ready' && flow ? [flow.resumeKey] : [];
      })
      .at(-1) ?? '';
  const drawn = (browser: FakeSocket, bytes: number) => {
    browser.receive(JSON.stringify({ type: 'ack', bytes }));
  };

  it('tells the machine, which keeps to the window by itself', async () => {
    const { browser, machine, join } = setUp({ flows: true });
    await join(FLOWS);
    machine.receive(Buffer.alloc(TERMINAL_WINDOW_BYTES));
    expect(machine.isPaused).toBe(false);
    drawn(browser, 10);
    expect(machine.frames).toEqual([]);
    drawn(browser, 100_000);
    expect(machine.frames).toEqual([{ type: 'ack', bytes: 100_000 }]);
    // More than there was.
    drawn(browser, 10 * MIB);
    expect(machine.frames).toHaveLength(1);
    // It says that it keeps to it, and does not.
    machine.receive(Buffer.alloc(TERMINAL_WINDOW_BYTES + 100_000));
    expect(machine.isPaused).toBe(true);
  });

  it('holds up a machine that is older than the window', async () => {
    const { browser, machine, join } = setUp({ flows: true });
    await join();
    machine.receive(Buffer.alloc(TERMINAL_WINDOW_BYTES));
    browser.drain();
    expect(machine.isPaused).toBe(true);
    drawn(browser, 1);
    expect(machine.isPaused).toBe(false);
    expect(machine.frames).toEqual([]);
  });

  it('answers for a browser that is older than the window', async () => {
    const { browser, machine, join } = setUp();
    await join(FLOWS);
    expect(browser.frames).toEqual([{ type: 'ready', expiresAt: '2026-01-01T01:00:00.000Z' }]);
    machine.receive(Buffer.alloc(100_000));
    expect(machine.frames).toEqual([]);
    browser.drain();
    expect(machine.frames).toEqual([{ type: 'ack', bytes: 100_000 }]);
  });

  it('gives a browser that comes back what it missed, once', async () => {
    const { relay, browser, machine, ends, join } = setUp({ flows: true });
    await join(FLOWS);
    browser.receive(Buffer.from('ls'));
    machine.receive(Buffer.from('one '));
    machine.receive(Buffer.from('two '));
    const key = keyOf(browser);
    browser.terminate();
    machine.receive(Buffer.from('three'));
    expect(ends).toEqual([]);

    const where = { resume: key, from: 6 };
    expect(relay.mayResume(HOLDER, where)).toBe(true);
    for (const [holder, query] of [
      [HOLDER, { ...where, resume: 'x'.repeat(43) }],
      [HOLDER, { ...where, from: 14 }],
      [{ ...HOLDER, sessionId: 'other' }, where],
      [{ ...HOLDER, webSessionId: 'other' }, where],
    ] as const) {
      expect(relay.mayResume(holder, query)).toBe(false);
    }
    const second = new FakeSocket();
    relay.resume(second, 6);
    expect(second.frames).toMatchObject([{ type: 'ready', flow: { received: 2 } }]);
    expect(second.text).toBe('o three');
    // It may not have got the new key. Once it says something, it has.
    expect(relay.mayResume(HOLDER, where)).toBe(true);
    second.receive(Buffer.from('!'));
    expect(relay.mayResume(HOLDER, where)).toBe(false);
    expect(relay.mayResume(HOLDER, { resume: keyOf(second), from: 13 })).toBe(true);
    // Before what it acknowledged there is nothing any more.
    drawn(second, 13);
    expect(relay.mayResume(HOLDER, { resume: keyOf(second), from: 12 })).toBe(false);
    expect(machine.text).toBe('ls!');
    relay.end('expired');
    expect(ends).toEqual([{ reason: 'expired', bytes: { toMachine: 3, fromMachine: 13 } }]);
  });

  it('takes a new connection before it notices that the old one is dead', async () => {
    const { relay, browser, machine, ends, join } = setUp({ flows: true });
    await join(FLOWS);
    const second = new FakeSocket();
    relay.resume(second, 0);
    expect(browser.readyState).toBe(3);
    browser.receive(Buffer.from('ghost'));
    machine.receive(Buffer.from('here'));
    expect([machine.text, second.text, ends]).toEqual(['', 'here', []]);
  });

  it('holds the shell up while nobody looks, and ends it when nobody comes', async () => {
    const { browser, machine, ends, join, relay } = setUp({ flows: true, idleTimeoutMs: 1_800_000 });
    await join();
    const key = keyOf(browser);
    browser.terminate();
    machine.receive(Buffer.alloc(TERMINAL_WINDOW_BYTES));
    expect(machine.isPaused).toBe(true);
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessResumeMs - 1_000);
    expect(ends).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(ends[0]?.reason).toBe('closed');
    expect(relay.mayResume(HOLDER, { resume: key, from: 0 })).toBe(false);
  });

  it('ends at once when the browser says goodbye, or rights are lost while it is away', async () => {
    const leaving = setUp({ flows: true });
    await leaving.join();
    leaving.browser.close();
    expect(leaving.ends[0]?.reason).toBe('closed');

    let end: AccessEndReason | null = null;
    const away = setUp({ flows: true, check: () => Promise.resolve({ end, inputIsActivity: true }) });
    await away.join();
    away.browser.terminate();
    end = 'signed_out';
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessCheckMs * 2);
    expect(away.ends[0]?.reason).toBe('signed_out');
  });

  it('says how far away the machine is', async () => {
    const { browser, machine, join } = setUp({ flows: true });
    machine.answersPings = false;
    await join(FLOWS);
    browser.receive('{"type":"ping","id":1}');
    vi.advanceTimersByTime(80);
    machine.emit('pong', machine.probes[0]);
    browser.receive('{"type":"ping","id":2}');
    expect(browser.frames.slice(1)).toMatchObject([
      { type: 'pong', id: 1, received: 0, machineMs: null },
      { type: 'pong', id: 2, received: 0, machineMs: 80 },
    ]);
    // An older runtime is asked for nothing that it does not know.
    expect(machine.frames).toEqual([]);
  });

  it('tells the answers of several probes apart, and believes none that waited or is made up', async () => {
    const { browser, machine, join } = setUp({ flows: true });
    machine.answersPings = false;
    await join(FLOWS);
    const measured = () => {
      browser.receive('{"type":"ping","id":1}');
      return (browser.frames.at(-1) as { machineMs: number | null }).machineMs;
    };
    vi.advanceTimersByTime(60);
    measured();
    vi.advanceTimersByTime(60);
    // The answer to the first one, while the second is still on its way.
    machine.emit('pong', machine.probes[0]);
    expect(measured()).toBe(120);
    machine.emit('pong', Buffer.from('99999999'));
    machine.emit('pong', Buffer.from('soon'));
    expect(measured()).toBe(120);
    // While the window is full nothing is read from the machine.
    machine.receive(Buffer.alloc(2 * TERMINAL_WINDOW_BYTES));
    expect(machine.isPaused).toBe(true);
    vi.advanceTimersByTime(5_000);
    browser.receive(`{"type":"ack","bytes":${String(2 * TERMINAL_WINDOW_BYTES)}}`);
    machine.emit('pong', machine.probes.at(-1));
    expect(measured()).toBe(120);
  });

  it('passes on what the two ends add to the distance', async () => {
    const { browser, machine, join } = setUp({ flows: true });
    await join('{"type":"opened","flow":true,"measures":true}');
    browser.receive('{"type":"ping","id":1}');
    expect(browser.frames.at(-1)).toMatchObject({
      parts: { relayMs: null, runtimeMs: null, answerMs: null },
    });
    expect(machine.frames).toEqual([{ type: 'measure' }]);
    machine.receive('{"type":"measured","runtimeMs":0.2,"answerMs":3}');
    machine.receive(Buffer.from('$ '));
    vi.advanceTimersByTime(2);
    browser.drain();
    browser.receive('{"type":"ping","id":2}');
    expect(browser.frames.at(-1)).toMatchObject({ parts: { relayMs: 2, runtimeMs: 0.2, answerMs: 3 } });
  });
});

describe('AccessRelay of a desktop', () => {
  it('waits as long as the machine is at work, and says what it does', async () => {
    const { relay, browser, machine, ends } = setUp({ kind: 'desktop', flows: true });
    relay.attachMachine(machine as unknown as WebSocket);
    machine.receive('{"type":"preparing","step":"installing"}');
    expect(browser.frames).toEqual([{ type: 'preparing', step: 'installing' }]);
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessConnectMs * 4);
    expect(ends).toEqual([]);
    // Nothing for the desktop is lost on a machine that does not listen yet.
    browser.receive(Buffer.from('early'));
    expect(machine.text).toBe('');
    machine.receive('{"type":"failed","problem":"no_space"}');
    await relay.ended;
    expect(ends).toMatchObject([{ reason: 'refused_by_machine' }]);
    expect(browser.frames.at(-1)).toEqual({
      type: 'ended',
      reason: 'refused_by_machine',
      problem: 'no_space',
    });
  });

  it('notices a browser that leaves meanwhile, and does not wait forever', async () => {
    const first = setUp({ kind: 'desktop' });
    first.relay.attachMachine(first.machine as unknown as WebSocket);
    first.machine.receive('{"type":"preparing","step":"installing"}');
    first.browser.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(first.ends).toMatchObject([{ reason: 'closed' }]);

    const second = setUp({ kind: 'desktop' });
    second.relay.attachMachine(second.machine as unknown as WebSocket);
    second.machine.receive('{"type":"preparing","step":"installing"}');
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMINGS.accessPrepareMs);
    expect(second.ends).toMatchObject([{ reason: 'machine_unreachable' }]);
  });

  it('has a larger window than a terminal', async () => {
    const { browser, machine, join } = setUp({ kind: 'desktop', flows: true });
    await join('{"type":"opened","flow":true}');
    machine.receive(Buffer.alloc(TERMINAL_WINDOW_BYTES * 2 + 1));
    browser.drain();
    expect(machine.isPaused).toBe(false);
    machine.receive(Buffer.alloc(DESKTOP_WINDOW_BYTES * 2));
    browser.drain();
    expect(machine.isPaused).toBe(true);
    browser.receive(JSON.stringify({ type: 'ack', bytes: DESKTOP_WINDOW_BYTES * 2 }));
    expect(machine.isPaused).toBe(false);
  });

  it('is activity while it is open, and ends when nobody uses it', async () => {
    const standing = { end: null, inputIsActivity: true, desktopIdleMs: 90_000 };
    const { browser, machine, typed, ends, join } = setUp({
      kind: 'desktop',
      check: () => Promise.resolve(standing),
    });
    await join();
    for (let second = 0; second < 80; second += 10) {
      await vi.advanceTimersByTimeAsync(10_000);
      // A film on it is not a person.
      machine.receive(Buffer.from('picture'));
    }
    expect(typed.length).toBeGreaterThanOrEqual(2);
    expect(typed.length).toBeLessThanOrEqual(3);
    browser.receive('{"type":"active"}');
    await vi.advanceTimersByTimeAsync(80_000);
    expect(ends).toEqual([]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ends).toMatchObject([{ reason: 'idle' }]);
  });

  it('is no activity where the platform says so', async () => {
    const { typed, join } = setUp({
      kind: 'desktop',
      check: () => Promise.resolve({ end: null, inputIsActivity: false }),
    });
    await join();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(typed).toEqual([]);
  });
});
