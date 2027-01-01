import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AccessOpened,
  AccessServerFrame,
  HarnessAccountView,
  page,
  ProviderProfileDetail,
  ProviderProfileList,
  Session,
} from '@yoke/contracts';
import { afterEach, beforeAll, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { until } from '../support/settings.ts';
import { kind, providers, report, required } from './installation.ts';

// How far away the machines of each region are, and what of it a person feels: the way in parts, the echo of
// a key, the answer to the pointer, and a full picture of the desktop. No turn runs. For each region of
// HOSTED_REGIONS it makes a profile and a session of its own, and removes both.

const NAME = process.env['HOSTED_PROFILE'] ?? 'latency check';
/** An empty one leaves the choice to the provider. */
const REGIONS = (process.env['HOSTED_REGIONS'] ?? '').split(',');
const ROUNDS = 40;

const at = (values: readonly number[], share: number): number =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))] ?? NaN;
const ms = (values: readonly number[]): string =>
  `${at(values, 0.5).toFixed(0)} ms (95 %: ${at(values, 0.95).toFixed(0)})`;

let person: Browser;
let account: HarnessAccountView | undefined;
const undo: (() => Promise<void>)[] = [];

/** One terminal or desktop, without a window, as an older web app opens it. */
class Access {
  readonly #socket: WebSocket;
  readonly frames: AccessServerFrame[] = [];
  bytes = Buffer.alloc(0);
  changedAt = 0;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on('message', (data: Buffer, isBinary) => {
      if (isBinary) {
        this.bytes = Buffer.concat([this.bytes, data]);
        this.changedAt = performance.now();
      } else this.frames.push(AccessServerFrame.parse(JSON.parse(data.toString())));
    });
    socket.on('error', (error) => {
      report(`the connection failed: ${error.message}`);
    });
  }
  static async open({ browser, path }: Conversation, what: 'terminal' | 'desktop', limit: number) {
    const opened = await browser.post(`${path}/access`, AccessOpened, { kind: what });
    const access = new Access(browser.openSocket(`${opened.streamPath}?ticket=${opened.ticket}`));
    await until(`the ${what}`, limit, () => {
      const ended = access.frames.find(({ type }) => type === 'ended');
      if (ended) throw new Error(`the ${what} ended: ${JSON.stringify(ended)}`);
      return access.frames.some(({ type }) => type === 'ready');
    });
    return access;
  }
  send(data: Buffer | string): void {
    this.#socket.send(data, { binary: typeof data !== 'string' });
  }
  close(): void {
    this.#socket.close();
  }
  /** Takes that many bytes, when they are there. */
  async take(length: number): Promise<Buffer> {
    const end = performance.now() + 20_000;
    while (this.bytes.length < length) {
      if (performance.now() > end) throw new Error(`waited in vain for ${String(length)} bytes`);
      await sleep(0);
    }
    const taken = this.bytes.subarray(0, length);
    this.bytes = this.bytes.subarray(length);
    return taken;
  }
  /** Until nothing came for a while. */
  async quiet(forMs = 400): Promise<void> {
    this.changedAt = performance.now();
    while (performance.now() - this.changedAt < forMs) await sleep(5);
  }
  /** What the indicator in the web app shows, in its parts. */
  async distance(): Promise<{ platform: number[]; machine: number[] }> {
    const platform: number[] = [];
    const machine: number[] = [];
    for (let id = 1; id <= ROUNDS; id++) {
      const since = performance.now();
      this.send(JSON.stringify({ type: 'ping', id }));
      let pong: AccessServerFrame | undefined;
      while (!pong && performance.now() - since < 10_000) {
        await sleep(0);
        pong = this.frames.find((frame) => frame.type === 'pong' && frame.id === id);
      }
      if (pong?.type !== 'pong') throw new Error('no answer to a ping');
      platform.push(performance.now() - since);
      if (pong.machineMs !== null) machine.push(pong.machineMs);
      // Longer than the way to the other side of the world, so that no answer is taken for that of the next.
      await sleep(350);
    }
    return { platform, machine };
  }
}

async function terminal(talk: Conversation) {
  const access = await Access.open(talk, 'terminal', 120);
  try {
    await until('the prompt', 30, () => access.bytes.length > 0);
    await access.quiet();
    const { platform, machine } = await access.distance();
    const echo: number[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      access.bytes = Buffer.alloc(0);
      const since = performance.now();
      access.send(Buffer.from('x'));
      await access.take(1);
      echo.push(performance.now() - since);
      await sleep(40);
    }
    return { platform, machine, echo };
  } finally {
    access.close();
  }
}

const words = (...values: number[]): Buffer => {
  const buffer = Buffer.alloc(values.length * 2);
  values.forEach((value, index) => buffer.writeUInt16BE(value, index * 2));
  return buffer;
};
const numbers = (...values: number[]): Buffer => {
  const buffer = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => buffer.writeInt32BE(value, index * 4));
  return buffer;
};
const encodings = (...values: number[]): Buffer =>
  Buffer.concat([Buffer.of(2, 0), words(values.length), numbers(...values)]);
const ask = (x: number, y: number, width: number, height: number): Buffer =>
  Buffer.concat([Buffer.of(3, 0), words(x, y, width, height)]);
const [RAW, TIGHT] = [0, 7];

/** Speaks VNC just enough to ask for pictures. */
async function desktop(talk: Conversation) {
  // The first one on a machine installs it.
  const access = await Access.open(talk, 'desktop', 420);
  try {
    await access.take(12 + 2 + 4);
    access.send(Buffer.concat([Buffer.from('RFB 003.008\n'), Buffer.of(1)]));
    access.send(Buffer.of(1));
    const start = await access.take(24);
    await access.take(start.readUInt32BE(20));
    const [width, height] = [start.readUInt16BE(0), start.readUInt16BE(2)];
    const { platform, machine } = await access.distance();
    // A small piece without compression has a known length. It is asked for right behind a move.
    access.send(encodings(RAW));
    const pointer: number[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      access.bytes = Buffer.alloc(0);
      const since = performance.now();
      access.send(Buffer.concat([Buffer.of(5, 0), words(100 + round * 5, 100), ask(0, 0, 8, 8)]));
      await access.take(4 + 12 + 8 * 8 * 4);
      pointer.push(performance.now() - since);
      await sleep(40);
    }
    const frames: string[] = [];
    for (const [name, quality, compression] of [
      ['sharp', 9, 1],
      ['usual', 6, 2],
      ['light', 2, 7],
    ] as const) {
      access.send(encodings(TIGHT, -32 + quality, -256 + compression));
      const times: number[] = [];
      let size = 0;
      for (let round = 0; round < 5; round++) {
        access.bytes = Buffer.alloc(0);
        const since = performance.now();
        access.send(ask(0, 0, width, height));
        // All of it: until nothing more came for a while.
        while (access.bytes.length === 0 || performance.now() - access.changedAt < 300) {
          if (performance.now() - since > 20_000) throw new Error('no picture came');
          await sleep(5);
        }
        times.push(access.changedAt - since);
        size = access.bytes.length;
      }
      frames.push(`${name} ${at(times, 0.5).toFixed(0)} ms, ${(size / 1024).toFixed(0)} KiB`);
    }
    return { platform, machine, pointer, frames, size: `${String(width)}x${String(height)}` };
  } finally {
    access.close();
  }
}

/** The installation may be restarting for a moment. */
const patiently = (what: string, done: () => Promise<boolean>) =>
  until(what, 280, async () => {
    await sleep(2_000);
    return done().catch(() => false);
  });
async function endSession(id: string): Promise<void> {
  const path = `${ORG}/sessions/${id}`;
  await patiently('the machine to be destroyed', async () => {
    const { status, machine } = await person.get(path, Session);
    if (status === 'open') await person.post(`${path}/end`, Session);
    // A provider that refused left nothing.
    return machine === null || machine.status === 'destroyed' || machine.status === 'failed';
  });
  report(`session ${id} has ended and its machine is gone`);
}
async function removeProfile(id: string, name: string): Promise<void> {
  await patiently('the profile to be deleted', async () => {
    const answer = await person.refusal(`${ORG}/provider-profiles/${id}`, { method: 'DELETE' });
    return answer === 'ok' || answer.startsWith('404');
  });
  report(`deleted ${name}`);
}

beforeAll(async () => {
  person = await Browser.signInAs(required('HOSTED_USER'), required('HOSTED_PASSWORD'));
  const accounts = await person.get(`${ORG}/harness-accounts`, page(HarnessAccountView));
  const own = accounts.items.find(({ label }) => label === process.env['HOSTED_ACCOUNT']);
  if (own) account = own;
  else report(`HOSTED_ACCOUNT can be: ${accounts.items.map(({ label }) => label).join(', ')}`);
  // An earlier run may have been cut off.
  const sessions = await person.get(`${ORG}/sessions?limit=100`, page(Session));
  for (const { id, title, status } of sessions.items) {
    if (status === 'open' && title.startsWith(`${NAME} ${kind}`)) await endSession(id);
  }
  const { items } = await person.get(`${ORG}/provider-profiles`, ProviderProfileList);
  for (const { id, name, disabled } of items) {
    const { versions } = await person.get(`${ORG}/provider-profiles/${id}`, ProviderProfileDetail);
    if (name.startsWith(`${NAME} ${kind}`)) {
      await removeProfile(id, name);
      continue;
    }
    const { region, instanceType } = versions.find(({ current }) => current)?.config ?? {};
    report(`profile "${name}"${disabled ? ' (off)' : ''}: ${JSON.stringify({ region, instanceType })}`);
  }
  const key = process.env['DAYTONA_API_KEY'];
  if (key) {
    const answer = await fetch('https://api.daytona.com/regions', {
      headers: { authorization: `Bearer ${key}` },
    });
    report(`regions of Daytona: ${String(answer.status)} ${await answer.text()}`);
  }
}, 600_000);

afterEach(async () => {
  for (const step of undo.splice(0).reverse()) {
    await step().catch((error: unknown) => {
      report(`SOMETHING IS LEFT: ${String(error)}`);
    });
  }
}, 600_000);

it.each(process.env['HOSTED_REGIONS'] === undefined ? [] : REGIONS)(
  'the way to a machine in region "%s"',
  async (region) => {
    const values = providers[kind]?.();
    if (!values || !account) throw new Error('needs a provider and HOSTED_ACCOUNT');
    const config: Record<string, unknown> = { ...values.config, region };
    if (region === '') delete config['region'];
    // The name of a profile that is being cleaned up is still taken.
    const name = `${NAME} ${kind} ${region} ${String(randomInt(1_000, 9_999))}`;
    const path = `${ORG}/provider-profiles`;
    const profile = await person.post(path, ProviderProfileDetail, { ...values, kind, name, config });
    undo.push(() => removeProfile(profile.id, name));
    const checked = await person.post(`${path}/${profile.id}/validate`, ProviderProfileDetail, {});
    expect(checked.versions[0]?.validation.problems).toEqual([]);
    await person.post(`${path}/${profile.id}/enable`, ProviderProfileDetail, {});
    const talk = await Conversation.start(person, undefined, {
      ...{ harness: account.harness, harnessAccountId: account.id, providerProfileId: profile.id },
      ...{ title: name, idleTimeoutSeconds: 900, maxLifetimeSeconds: 2_400, keepOpen: true },
    });
    talk.stream.close();
    undo.push(() => endSession(talk.id));
    await person.post(`${talk.path}/machine/wake`, Session, { startNew: true });
    await until('the machine', 400, async () => {
      await sleep(1_000);
      const { machine } = await talk.session();
      if (machine?.status === 'failed') throw new Error(`no machine: ${String(machine.failure)}`);
      return machine?.status === 'running';
    });
    const shell = await terminal(talk);
    const picture = await desktop(talk);
    report(
      [
        `RESULT ${name}`,
        `you and the server ${ms(shell.platform)}`,
        `server and machine ${ms(shell.machine)}, later ${ms(picture.machine)}`,
        `echo of a key ${ms(shell.echo)}`,
        `pointer ${ms(picture.pointer)}`,
        `picture ${picture.size}: ${picture.frames.join('; ')}`,
      ].join('\n  '),
    );
  },
  1_200_000,
);

it('knows the regions of the profiles', () => {
  expect(person.me).toBeDefined();
});
