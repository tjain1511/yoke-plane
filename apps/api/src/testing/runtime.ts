import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ControlFrame, type RuntimeFrame } from '@yoke/contracts';
import {
  createMachineGeneration,
  getCurrentMachine,
  type Machine,
  mintRuntimeToken,
  notifyRuntimeControl,
  setMachineStatus,
  withTenant,
} from '@yoke/db';
import { nextMachineStatus, type MachineEvent } from '@yoke/domain';
import { getHarnessAdapter, registeredHarnessKinds } from '@yoke/harness-adapters';
import { WebSocket } from 'ws';
import { createLogger } from '../../../runtime/src/logger.ts';
import { Redactor } from '../../../runtime/src/redactor.ts';
import { Runtime } from '../../../runtime/src/runtime.ts';
import { type TestApi, until } from './api.ts';

const execute = promisify(execFile);

/** Moves a machine through the domain's events, as the worker would. */
export async function moveMachine(api: TestApi, machine: Machine, events: MachineEvent[]): Promise<Machine> {
  let current = machine;
  for (const event of events) {
    const next = nextMachineStatus(current.status, event);
    if (!next.ok) throw new Error(next.error);
    const change = { machineId: current.id, from: current.status, to: next.value, now: api.clock.now() };
    const moved = await withTenant(api.db.app, api.acme, (trx) => setMachineStatus(trx, api.acme, change));
    if (!moved.ok) throw new Error(moved.error);
    current = moved.value;
  }
  return current;
}

/** Stands in for the worker: a new machine generation, booting, and the token for its runtime. */
export async function bootMachine(
  api: TestApi,
  sessionId: string,
): Promise<{ machine: Machine; token: string }> {
  const { acme, clock, db } = api;
  const requested = await withTenant(db.app, acme, (trx) =>
    createMachineGeneration(trx, acme, {
      sessionId,
      profileVersionId: acme.profileVersionId,
      now: clock.now(),
    }),
  );
  if (!requested.ok) throw new Error(requested.error);
  const machine = await moveMachine(api, requested.value, ['claim', 'provider_ready']);
  return { machine, token: await mintToken(api, machine) };
}

export const mintToken = ({ db, acme, clock }: TestApi, machine: Machine, seconds = 300): Promise<string> =>
  withTenant(db.app, acme, (trx) =>
    mintRuntimeToken(trx, acme, {
      machineId: machine.id,
      expiresAt: new Date(clock.now().getTime() + seconds * 1000),
    }),
  );

export const notifyMachine = ({ db, acme }: TestApi, machine: Machine): Promise<void> =>
  withTenant(db.app, acme, (trx) => notifyRuntimeControl(trx, acme, machine.id));

export async function currentMachine({ db, acme }: TestApi, sessionId: string): Promise<Machine> {
  const machine = await withTenant(db.app, acme, (trx) => getCurrentMachine(trx, acme, sessionId));
  if (!machine) throw new Error('session has no machine');
  return machine;
}

/** The real runtime from apps/runtime with the fake harness, connected to the api under test. */
export async function startRuntime(api: TestApi, token: string) {
  const workdir = await mkdtemp(join(tmpdir(), 'yoke-api-test-'));
  const redactor = new Redactor();
  redactor.remember('runtime-token', [token]);
  const logs: string[] = [];
  const runtime = new Runtime({
    controlPlaneUrl: api.url,
    token,
    runtimeVersion: 'test',
    workdir,
    harnesses: registeredHarnessKinds(),
    access: ['terminal', 'port', 'exec'],
    getAdapter: getHarnessAdapter,
    redactor,
    log: createLogger('trace', redactor, (line) => logs.push(line)),
    heartbeatIntervalMs: 50,
    backoff: { minMs: 10, maxMs: 50 },
    interruptGraceMs: 500,
    stopGraceMs: 500,
  });
  runtime.start();
  return {
    runtime,
    logs,
    workdir,
    /** What a program outside of any turn finds, which knows nothing of the session but this file. */
    outside: async (): Promise<Record<string, string>> => {
      const script = `. ${join(workdir, '.yoke', 'environment', 'load.sh')}; env`;
      const env = { PATH: process.env['PATH'] ?? '' };
      const { stdout } = await execute('sh', ['-c', script], { env });
      const lines = stdout.split('\n').map((line): [string, string] => {
        const end = line.indexOf('=');
        return [line.slice(0, end), line.slice(end + 1)];
      });
      return Object.fromEntries(lines);
    },
    stop: async () => {
      await runtime.stop('test over');
      await rm(workdir, { recursive: true, force: true });
    },
  };
}

type FrameOf<T extends ControlFrame['type']> = Extract<ControlFrame, { type: T }>;

/** A bare WebSocket client, to send what the real runtime never would. */
export class RawRuntime {
  readonly received: ControlFrame[] = [];
  closeCode: number | undefined;
  readonly #socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on('message', (data: Buffer) => {
      this.received.push(ControlFrame.parse(JSON.parse(data.toString())));
    });
    socket.on('close', (code) => {
      this.closeCode = code;
    });
    socket.on('error', () => undefined);
  }

  static async open(api: TestApi): Promise<RawRuntime> {
    const socket = new WebSocket(`${api.url.replace('http', 'ws')}/runtime/v1/connect`);
    const runtime = new RawRuntime(socket);
    await once(socket, 'open');
    return runtime;
  }

  /** Opens a connection and says hello. `abilities`: what it says beyond the least. */
  static async connect(
    api: TestApi,
    token: string,
    abilities: Partial<Extract<RuntimeFrame, { type: 'hello' }>> = {},
  ): Promise<RawRuntime> {
    const runtime = await RawRuntime.open(api);
    const hello = { type: 'hello', protocol: 1, token, runtimeVersion: 'raw', harnesses: ['fake'] } as const;
    runtime.send({ ...hello, ...abilities } as RuntimeFrame);
    return runtime;
  }

  send(frame: RuntimeFrame): void {
    this.sendText(JSON.stringify(frame));
  }
  sendText(text: string): void {
    this.#socket.send(text);
  }
  event(turnId: string, seq: number, event: Extract<RuntimeFrame, { type: 'turn.event' }>['event']): void {
    this.send({ type: 'turn.event', turnId, seq, event });
  }

  all<T extends ControlFrame['type']>(type: T): FrameOf<T>[] {
    return this.received.filter((frame): frame is FrameOf<T> => frame.type === type);
  }
  /** The nth frame of a type, from 1. */
  next<T extends ControlFrame['type']>(type: T, count = 1): Promise<FrameOf<T>> {
    return until(() => this.all(type)[count - 1], `frame ${type} number ${String(count)}`);
  }
  closed(): Promise<number> {
    return until(() => this.closeCode, 'the connection to close');
  }
  /** Drops the connection without a closing handshake, as a network failure does. */
  drop(): void {
    this.#socket.terminate();
  }
}
