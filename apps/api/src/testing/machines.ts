import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ComputeAdapter, computeAdapters } from '@yoke/compute-adapters';
import type { Machine } from '@yoke/db';
import { type TestApi, type TestBrowser, until } from './api.ts';
import { bootMachine, currentMachine } from './runtime.ts';

const CONTEXT = { profile: { id: 'local', kind: 'local', config: {} }, credentials: {} };

/** Machines whose runtimes are processes of their own, as the worker starts them. */
export class LocalMachines {
  readonly baseDir: string;
  readonly #compute: ComputeAdapter;
  readonly #keys: string[] = [];

  private constructor(baseDir: string) {
    this.baseDir = baseDir;
    const runtimeEnv = { YOKE_HEARTBEAT_INTERVAL_MS: '100' };
    this.#compute = computeAdapters({ local: { baseDir, runtimeEnv } })('local');
  }

  static async create(): Promise<LocalMachines> {
    return new LocalMachines(await mkdtemp(join(tmpdir(), 'yoke-access-')));
  }

  /** A session of `owner` with a machine that is connected through `via`. */
  async start(
    api: TestApi,
    owner: TestBrowser,
    via = api,
  ): Promise<{ sessionId: string; machine: Machine; directory: string }> {
    const { id: sessionId } = await api.createSession(owner);
    const { machine, token } = await bootMachine(api, sessionId);
    const { machineKey } = machine;
    const ref = { machineKey, providerId: machineKey };
    this.#keys.push(machineKey);
    await this.#compute.create(CONTEXT, { machineKey, lifetimeDeadlineAt: machine.lifetimeDeadlineAt });
    await this.#compute.bootstrap(CONTEXT, ref, { controlPlaneUrl: via.url, token, runtimeVersion: 'test' });
    const directory = await until(
      async () => (await currentMachine(api, sessionId)).directory ?? undefined,
      'the machine to connect and to report',
      // It is a process of its own, which takes its time on a busy computer.
      30_000,
    );
    return { sessionId, machine: await currentMachine(api, sessionId), directory };
  }

  async destroyAll(): Promise<void> {
    for (const machineKey of this.#keys.splice(0)) {
      await this.#compute.destroy(CONTEXT, { machineKey, providerId: machineKey });
    }
  }

  async close(): Promise<void> {
    await this.destroyAll();
    await rm(this.baseDir, { recursive: true, force: true });
  }
}
