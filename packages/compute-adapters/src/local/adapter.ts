import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ComputeAdapter, MachineObservation, ObservedMachineState } from '../adapter.ts';
import { ComputeNotAllowedError, MachineNotFoundError, MachineNotRunningError } from '../errors.ts';
import { identify, processState, signalGroup, waitForState } from './process.ts';
import { MachineStore, type MachineRecord } from './store.ts';

export interface LocalAdapterOptions {
  /** Holds one directory per machine. Workers that share it see the same machines. */
  baseDir?: string;
  /** The command that runs the runtime. Defaults to `apps/runtime/src/main.ts` of this checkout. */
  runtimeCommand?: readonly [string, ...string[]];
  /** Extra variables for the runtime process, such as LOG_LEVEL. Never secrets. */
  runtimeEnv?: Readonly<Record<string, string>>;
  /** How long `destroy` waits for a clean exit before it kills the process. */
  killGraceMs?: number;
  /** For tests: `disk` ends the runtime at a pause, like providers that stop the whole machine. */
  pauseKeeps?: 'memory' | 'disk';
}

/** Node runs the TypeScript entry directly, so no build is needed in the development image. */
const defaultRuntimeCommand = (): [string, ...string[]] => [
  process.execPath,
  '--disable-warning=ExperimentalWarning',
  fileURLToPath(new URL('../../../../apps/runtime/src/main.ts', import.meta.url)),
];

/** Serializes operations on one machine directory within this process. */
const queues = new Map<string, Promise<unknown>>();
async function exclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(task, task);
  queues.set(key, run);
  try {
    return await run;
  } finally {
    if (queues.get(key) === run) queues.delete(key);
  }
}

const observe = (record: MachineRecord): MachineObservation => {
  let state: ObservedMachineState = 'created';
  if (record.paused) {
    state = 'paused';
  } else if (record.runtime) {
    state = ({ running: 'running', stopped: 'paused', gone: 'stopped' } as const)[
      processState(record.runtime)
    ];
  }
  return {
    ref: { machineKey: record.machineKey, providerId: record.machineKey },
    state,
    createdAt: new Date(record.createdAt),
  };
};

/** Every local machine under a base directory, whatever profile it belongs to. For diagnostics. */
export async function* listLocalMachines(baseDir?: string): AsyncGenerator<MachineObservation> {
  const store = new MachineStore(baseDir ?? join(tmpdir(), 'yoke-machines'));
  for await (const record of store.list()) yield observe(record);
}

/**
 * DEVELOPMENT ONLY. A "machine" is a runtime process with its own directory, and offers no
 * isolation. Processes outlive the worker that started them, as real machines do.
 */
export function createLocalAdapter(options: LocalAdapterOptions = {}): ComputeAdapter {
  if (process.env['NODE_ENV'] === 'production') {
    throw new ComputeNotAllowedError('the local compute adapter does not run in production');
  }
  const store = new MachineStore(options.baseDir ?? join(tmpdir(), 'yoke-machines'));
  const [command, ...args] = options.runtimeCommand ?? defaultRuntimeCommand();
  const killGraceMs = options.killGraceMs ?? 3_000;
  const pauseKeeps = options.pauseKeeps ?? 'memory';

  const lock = <T>(machineKey: string, task: () => Promise<T>) => exclusive(store.dir(machineKey), task);

  const stopProcess = async (runtime: NonNullable<MachineRecord['runtime']>): Promise<void> => {
    signalGroup(runtime, 'SIGTERM');
    // A paused process handles the signal only after it continues.
    signalGroup(runtime, 'SIGCONT');
    await waitForState(runtime, 'gone', killGraceMs);
    // Also ends children that outlived the runtime.
    signalGroup(runtime, 'SIGKILL');
    if (!(await waitForState(runtime, 'gone', 5_000))) {
      throw new Error(`process ${String(runtime.pid)} did not end`);
    }
  };

  const liveRuntime = (machineKey: string) => {
    const record = store.read(machineKey);
    if (!record) throw new MachineNotFoundError({ machineKey });
    if (!record.runtime || processState(record.runtime) === 'gone') {
      throw new MachineNotRunningError({ machineKey });
    }
    return record.runtime;
  };

  const signalAndWait = async (machineKey: string, signal: 'SIGSTOP' | 'SIGCONT'): Promise<void> => {
    const runtime = liveRuntime(machineKey);
    signalGroup(runtime, signal);
    if (!(await waitForState(runtime, signal === 'SIGSTOP' ? 'stopped' : 'running', 5_000))) {
      throw new MachineNotRunningError({ machineKey });
    }
  };

  /** The mark comes first, so a pause that was cut short is not taken for a runtime that crashed. */
  const stopMachine = async (machineKey: string): Promise<void> => {
    const record = store.read(machineKey);
    const runtime = record?.paused ? record.runtime : liveRuntime(machineKey);
    if (!record || !runtime) return;
    store.update({ ...record, paused: true });
    await stopProcess(runtime);
  };
  const startMachine = (machineKey: string): void => {
    const record = store.read(machineKey);
    if (!record) throw new MachineNotFoundError({ machineKey });
    const { paused, ...awake } = record;
    if (paused) store.update(awake);
  };

  return {
    kind: 'local',

    capabilities: () =>
      Promise.resolve({
        isolation: 'process',
        pause: pauseKeeps,
        maxLifetimeSeconds: null,
        egressPolicy: false,
        nestedContainers: false,
        privateNetworks: false,
        desktop: true,
        idempotency: 'key',
        maxCpu: availableParallelism(),
        maxMemoryMib: Math.floor(totalmem() / 1024 ** 2),
        harnesses: null,
      }),

    validateProfile: () => Promise.resolve({ ok: true }),

    create: ({ profile }, { machineKey }) =>
      lock(machineKey, async () => {
        await store.add({
          machineKey,
          profileId: profile.id,
          createdAt: new Date().toISOString(),
          runtime: null,
        });
        return { machineKey, providerId: machineKey };
      }),

    get: (_ctx, { machineKey }) => {
      const record = store.read(machineKey);
      return Promise.resolve(record && observe(record));
    },

    /** A process has all of the computer that it runs on. */
    size: () => Promise.resolve(null),

    async *list({ profile }) {
      for await (const record of store.list()) {
        // A machine without a record has no known profile; show it to everyone so it gets cleaned up.
        if (record.profileId === '' || record.profileId === profile.id) yield observe(record);
      }
    },

    pause: (_ctx, { machineKey }) =>
      lock(machineKey, () =>
        pauseKeeps === 'disk' ? stopMachine(machineKey) : signalAndWait(machineKey, 'SIGSTOP'),
      ),
    resume: async (_ctx, { machineKey }) => {
      await lock(machineKey, async () => {
        if (pauseKeeps === 'disk') startMachine(machineKey);
        else await signalAndWait(machineKey, 'SIGCONT');
      });
      return { firesAt: null };
    },
    rearmBackstop: () => Promise.resolve({ firesAt: null }),

    destroy: (_ctx, { machineKey }) =>
      lock(machineKey, async () => {
        const runtime = store.read(machineKey)?.runtime;
        if (runtime) await stopProcess(runtime);
        await store.remove(machineKey);
      }),

    bootstrap: (_ctx, { machineKey }, boot) =>
      lock(machineKey, async () => {
        const record = store.read(machineKey);
        if (!record) throw new MachineNotFoundError({ machineKey });
        if (record.paused) throw new MachineNotRunningError({ machineKey });
        const tokenHash = createHash('sha256').update(boot.token).digest('hex');
        if (record.runtime) {
          const alive = processState(record.runtime) !== 'gone';
          if (alive && record.runtime.tokenHash === tokenHash) {
            return { started: false, timings: {} };
          }
          await stopProcess(record.runtime);
        }

        const workdir = store.workdir(machineKey);
        const log = openSync(store.logFile(machineKey), 'a', 0o600);
        try {
          const child = spawn(command, args, {
            cwd: workdir,
            // Its own process group, so signals reach harness children and the worker can exit.
            detached: true,
            stdio: ['ignore', log, log],
            // Only what the runtime needs: the worker's environment holds platform secrets.
            env: {
              PATH: process.env['PATH'],
              HOME: workdir,
              ...options.runtimeEnv,
              YOKE_CONTROL_PLANE_URL: boot.controlPlaneUrl,
              YOKE_RUNTIME_TOKEN: boot.token,
              YOKE_RUNTIME_VERSION: boot.runtimeVersion,
              YOKE_WORKDIR: workdir,
              YOKE_SHARED_HOST: 'true',
            },
          });
          const id = child.pid === undefined ? null : identify(child.pid);
          if (id) store.update({ ...record, runtime: { ...id, tokenHash } });
          child.unref();
          // Rejects if the command could not be started.
          await once(child, 'spawn');
          if (!id) throw new MachineNotRunningError({ machineKey });
          return { started: true, timings: {} };
        } finally {
          closeSync(log);
        }
      }),
  };
}
