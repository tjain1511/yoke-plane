/**
 * How a terminal feels at a distance: the time from a key to its echo, the throughput, and how long a
 * flood goes on after Ctrl+C. Goes the whole way, over real sockets: a WebSocket as the browser opens it,
 * the api with its database, the runtime as a process of its own, a real shell. Two slow networks stand
 * for the distance. See "How smooth a terminal is" in docs/development/testing.md for how to run it.
 *
 *   tsx src/access/terminal.bench.ts [round trips in ms, default 0 50 150 300]
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { computeAdapters } from '@yoke/compute-adapters';
import type { AccessOpened, AccessServerFrame } from '@yoke/contracts';
import { SlowNetwork } from '@yoke/testing/slow-network';
import { WebSocket } from 'ws';
import { openTerminal } from '../../../runtime/src/terminal.ts';
import { startTestApi, type TestApi, until } from '../testing/api.ts';
import { bootMachine, currentMachine } from '../testing/runtime.ts';

const CONTEXT = { profile: { id: 'local', kind: 'local', config: {} }, credentials: {} };
const KEYS = 60;
/** What xterm.js parses and draws on a phone or a busy laptop, roughly. A fast desktop does ten times that. */
const TAB_BYTES_PER_MS = 3_000;
/** As `TERMINAL_ACK_BYTES`, written out so that this file also runs with versions from before it. */
const ACK_BYTES = 64 * 1024;

const middle = (values: number[], at = 0.5) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * at))] ?? NaN;
const ms = (value: number) => `${value.toFixed(value < 10 ? 1 : 0)} ms`;

/** Types one key after the other, like a person, and waits for each to come back. */
async function echoTimes(type: (key: string) => void, seen: () => string): Promise<number[]> {
  const times: number[] = [];
  for (let index = 0; index < KEYS; index++) {
    const before = seen().length;
    const at = performance.now();
    type('x');
    while (seen().length === before) await sleep(0);
    times.push(performance.now() - at);
    await sleep(20);
  }
  return times;
}

async function shellAlone(): Promise<number[]> {
  const terminal = await openTerminal(tmpdir());
  let text = '';
  terminal.output.on('data', (data: Buffer) => (text += data.toString()));
  await until(() => text.includes('$'), 'the prompt');
  const times = await echoTimes(
    (key) => terminal.input.write(key),
    () => text,
  );
  await terminal.close();
  return times;
}

/** A tab that takes output only as fast as it can draw it. Without flow control, the rest waits in it. */
class Tab {
  readonly socket: WebSocket;
  drawn = '';
  total = 0;
  waiting = 0;
  mostWaiting = 0;
  ready = false;
  #freeAt = 0;
  #flows = false;
  #acknowledged = 0;

  constructor(url: string, headers: Record<string, string>) {
    this.socket = new WebSocket(url.replace(/^http/, 'ws'), { headers, perMessageDeflate: false });
    this.socket.on('message', (data: Buffer, isBinary) => {
      if (!isBinary) {
        const frame = JSON.parse(data.toString()) as AccessServerFrame;
        if (frame.type !== 'ready') return;
        this.ready = true;
        this.#flows = frame.flow !== undefined;
        return;
      }
      this.waiting += data.length;
      this.mostWaiting = Math.max(this.mostWaiting, this.waiting);
      this.#freeAt = Math.max(this.#freeAt, performance.now()) + data.length / TAB_BYTES_PER_MS;
      const draw = () => {
        this.waiting -= data.length;
        this.total += data.length;
        this.drawn = (this.drawn + data.toString()).slice(-10_000);
        if (!this.#flows || this.total - this.#acknowledged < ACK_BYTES) return;
        this.#acknowledged = this.total;
        this.socket.send(JSON.stringify({ type: 'ack', bytes: this.total }));
      };
      const wait = this.#freeAt - performance.now();
      if (wait < 1) draw();
      else setTimeout(draw, wait);
    });
  }
  type(text: string): void {
    this.socket.send(Buffer.from(text), { binary: true });
  }
}

async function measure(api: TestApi, baseDir: string, roundTripMs: number) {
  const { port } = new URL(api.url);
  // Half of the way on each side of the control plane, and a tenth of it as jitter.
  const distance = { port: Number(port), oneWayMs: roundTripMs / 4, jitterMs: roundTripMs / 20 };
  const [near, far] = await Promise.all([SlowNetwork.start(distance), SlowNetwork.start(distance)]);
  const compute = computeAdapters({ local: { baseDir } })('local');
  const member = await api.browser('member@example.test');
  const { id: sessionId } = await api.createSession(member);
  const { machine, token } = await bootMachine(api, sessionId);
  const { machineKey } = machine;
  const ref = { machineKey, providerId: machineKey };
  await compute.create(CONTEXT, { machineKey, lifetimeDeadlineAt: machine.lifetimeDeadlineAt });
  await compute.bootstrap(CONTEXT, ref, { controlPlaneUrl: far.url, token, runtimeVersion: 'bench' });
  await until(async () => (await currentMachine(api, sessionId)).access ?? undefined, 'the machine');

  const openedAt = performance.now();
  const path = `/api/v1/orgs/acme/sessions/${sessionId}/access`;
  const { body } = await member.call<AccessOpened>('POST', path, { kind: 'terminal' });
  const tab = new Tab(`${near.url}${body.streamPath}?ticket=${body.ticket}&flow=1`, {
    ...member.credentials,
    origin: 'http://127.0.0.1:5173',
  });
  await until(() => tab.ready && tab.drawn.includes('$'), 'the prompt');
  const openMs = performance.now() - openedAt;

  const echo = await echoTimes(
    (key) => {
      tab.type(key);
    },
    () => tab.drawn,
  );
  tab.type('\x15');

  const MEGABYTES = 30;
  const before = tab.total;
  const startedAt = performance.now();
  tab.type(`head -c ${String(MEGABYTES)}000000 /dev/zero | tr '\\0' x; echo; echo fin''ished\r`);
  await until(() => tab.drawn.includes('finished'), 'the end of the output', 120_000);
  const throughput = (tab.total - before) / 1e6 / ((performance.now() - startedAt) / 1000);

  tab.mostWaiting = 0;
  tab.type("tr '\\0' x </dev/zero\r");
  await sleep(3_000);
  const interruptedAt = performance.now();
  tab.type("\x03echo again''there\r");
  await until(() => tab.drawn.includes('againthere'), 'the shell after Ctrl+C', 120_000);
  const interruptMs = performance.now() - interruptedAt;

  tab.socket.terminate();
  await compute.destroy(CONTEXT, ref);
  await Promise.all([near.close(), far.close()]);
  return { openMs, echo, throughput, interruptMs, waiting: tab.mostWaiting };
}

const asked = process.argv.slice(2).map(Number);
const alone = await shellAlone();
console.log(`shell alone: echo ${ms(middle(alone))}, slowest of twenty ${ms(middle(alone, 0.95))}`);
const baseDir = await mkdtemp(join(tmpdir(), 'yoke-bench-'));
const api = await startTestApi();
console.log(
  '| round trip | open | echo, median | echo, 95 % | throughput | Ctrl+C in a flood | most in the tab |',
);
console.log('| --- | --- | --- | --- | --- | --- | --- |');
for (const roundTripMs of asked.length > 0 ? asked : [0, 50, 150, 300]) {
  const { openMs, echo, throughput, interruptMs, waiting } = await measure(api, baseDir, roundTripMs);
  const cells = [
    ms(roundTripMs),
    ms(openMs),
    ms(middle(echo)),
    ms(middle(echo, 0.95)),
    `${throughput.toFixed(1)} MB/s`,
    ms(interruptMs),
    `${(waiting / 1e6).toFixed(2)} MB`,
  ];
  console.log(`| ${cells.join(' | ')} |`);
}
await api.close();
await rm(baseDir, { recursive: true, force: true });
