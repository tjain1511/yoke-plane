import { setTimeout as sleep } from 'node:timers/promises';
import { providerBackstopSeconds } from '@yoke/domain';
import { z } from 'zod';
import type {
  Backstop,
  ComputeAdapter,
  ComputeCapabilities,
  MachineObservation,
  MachineRef,
  ObservedMachineState,
  ProviderContext,
} from '../adapter.ts';
import {
  beyondLimit,
  ComputeRejectedError,
  ComputeTimeoutError,
  MachineNotFoundError,
  MachineNotRunningError,
} from '../errors.ts';
import { type Look, whenReady, withWait } from '../ready.ts';
import { installRuntime, type MachineShell, runtimeBundleLoader, sha256 } from '../bootstrap.ts';
import { DaytonaClient } from './client.ts';
import { DaytonaConfig } from './config.ts';

export interface DaytonaAdapterOptions {
  /**
   * Marks this installation's machines. Two installations that share a Daytona project and this
   * value would destroy each other's machines as orphans, so there is no default.
   */
  platformId: string;
  /**
   * The self-contained runtime, built by `pnpm --filter @yoke/runtime build`. Only `bootstrap` needs
   * it.
   */
  runtimeBundle?: string;
  now?: () => Date;
  /** For tests. */
  timing?: Partial<DaytonaTiming>;
}

export interface DaytonaTiming {
  callTimeoutMs: number;
  retryDelayMs: number;
  /** Between two looks at a machine that is changing its state. */
  pollMs: number;
  /** How long to wait for a machine to reach a state before the caller has to try again. */
  transitionMs: number;
  /**
   * How long a machine that was seen running may lack what a bootstrap needs. The controller repeats the
   * bootstrap a few times, and all of that has to fit into the time for a boot.
   */
  readyMs: number;
  /** How long a new machine may be missing from the label search. */
  searchLagMs: number;
  limitsCacheMs: number;
}

const TIMING: DaytonaTiming = {
  callTimeoutMs: 30_000,
  retryDelayMs: 500,
  pollMs: 1_000,
  transitionMs: 120_000,
  readyMs: 30_000,
  searchLagMs: 20_000,
  limitsCacheMs: 600_000,
};

export const MACHINE_LABEL = 'yoke-machine';
export const PLATFORM_LABEL = 'yoke-platform';

const PAGE = 200;

const Sandbox = z.object({
  id: z.string(),
  status: z.string(),
  error: z.string().nullish(),
  labels: z.record(z.string(), z.string()).nullish(),
  created_at: z.string().nullish(),
  toolbox_proxy_url: z.string().nullish(),
  lifecycle_policy: z.object({ timeout_at: z.string().nullish() }).nullish(),
  cpu: z.number().nullish(),
  cores_max: z.number().nullish(),
  memory_mib: z.number().nullish(),
  memory_max_mib: z.number().nullish(),
  disk_max_mib: z.number().nullish(),
});
type Sandbox = z.infer<typeof Sandbox>;

const Created = z.object({ id: z.string() });
const SearchPage = z.object({ sandboxes: z.array(Sandbox), next_cursor: z.string().nullish() });
const Regions = z.object({ regions: z.array(z.object({ id: z.string(), available: z.boolean() })) });
const CurrentKey = z.object({ context: z.object({ org_id: z.string() }) });
const Limits = z.object({
  sandbox_resources: z
    .object({ max_cores: z.number(), max_memory_mib: z.number(), max_disk_mib: z.number().optional() })
    .optional(),
  sandbox_timeout: z.object({ max_seconds: z.number().int().positive() }).optional(),
});
type Limits = z.infer<typeof Limits>;
const Process = z.object({
  exitCode: z.number().nullish(),
  reason: z.string().nullish(),
  logs: z.object({ frames: z.array(z.object({ channel: z.string(), data: z.string() })) }).nullish(),
});

/** Daytona counts in cores, of which a machine sees two processors each. */
const VCPUS_PER_CORE = 2;
/** What Daytona calls the parts of a size when it refuses one. */
const SIZE = /\b(?:cpu|cores_max|(?:memory|disk)(?:_max)?_mib)\b/;
/** A create that the plan does not allow. Any other error stays as it is. */
function limitOf(error: unknown): unknown {
  if (!(error instanceof ComputeRejectedError || error instanceof ComputeTimeoutError)) return error;
  const [, code, said] = /\((\w+): (?:bad request: )?(.*)\)$/s.exec(error.message) ?? [];
  if (said === undefined) return error;
  // The client takes a 429 for a busy moment, but this one stays.
  const isLimit = code === 'LIMIT_EXCEEDED' || (code === 'BAD_REQUEST' && SIZE.test(said));
  return isLimit ? beyondLimit('Daytona', said) : error;
}

/** Documented for Daytona's smallest plan. Used when the account's own limits cannot be read. */
const DEFAULT_LIMITS = { cores: 64, memoryMib: 131_072, timeoutSeconds: 86_400 };

/**
 * Null once nothing is left. `deleting` still counts as existing. An unknown status reads as
 * `running`, the only state on which nobody acts.
 */
function observedState(status: string): ObservedMachineState | null {
  switch (status) {
    case 'queued':
    case 'pending':
    case 'assigned':
    case 'booting':
      return 'created';
    case 'paused':
      return 'paused';
    case 'stopping':
    case 'stopped':
    case 'deleting':
    case 'failed':
    case 'lost':
      return 'stopped';
    case 'deleted':
      return null;
    default:
      return 'running';
  }
}

interface Session {
  client: DaytonaClient;
  config: DaytonaConfig;
}

/** Machines on Daytona sandboxes: microVMs that keep their memory while paused. */
export function createDaytonaAdapter(options: DaytonaAdapterOptions): ComputeAdapter {
  const { platformId } = options;
  const timing = { ...TIMING, ...options.timing };
  const now = options.now ?? (() => new Date());
  const limitsCache = new Map<string, { limits: Limits; until: number }>();
  const loadBundle = runtimeBundleLoader(options.runtimeBundle);

  /** The problems never repeat a value, because one may have been put in the wrong field. */
  const parse = ({
    profile,
    credentials,
  }: ProviderContext): { session: Session } | { problems: string[] } => {
    const config = DaytonaConfig.safeParse(profile.config);
    const problems = config.success
      ? []
      : config.error.issues.map(({ path, message }) => `${path.join('.') || 'configuration'}: ${message}`);
    const apiKey = credentials['apiKey'];
    if (!apiKey) problems.push('no API key is configured for this provider profile');
    if (!config.success || !apiKey) return { problems };
    const { callTimeoutMs, retryDelayMs } = timing;
    const client = new DaytonaClient({
      baseUrl: config.data.baseUrl,
      apiKey,
      timeoutMs: callTimeoutMs,
      retryDelayMs,
    });
    return { session: { client, config: config.data } };
  };

  const open = (ctx: ProviderContext): Session => {
    const parsed = parse(ctx);
    if ('problems' in parsed) throw new ComputeRejectedError(parsed.problems.join('; '));
    return parsed.session;
  };

  const read = async (client: DaytonaClient, path: string): Promise<unknown> =>
    (await client.call('GET', path, { idempotent: true })).json;

  /** Null when it is gone. */
  const find = async (client: DaytonaClient, id: string): Promise<Sandbox | null> => {
    const path = `/sandboxes/${encodeURIComponent(id)}`;
    const { status, json } = await client.call('GET', path, { idempotent: true, expect: [404] });
    if (status === 404) return null;
    const sandbox = Sandbox.parse(json);
    return sandbox.status === 'deleted' ? null : sandbox;
  };

  /** Looks until `done` returns something other than undefined. */
  const until = async <T>(
    client: DaytonaClient,
    id: string,
    goal: string,
    done: (sandbox: Sandbox | null) => T | undefined,
  ): Promise<T> => {
    const deadline = performance.now() + timing.transitionMs;
    for (;;) {
      const sandbox = await find(client, id);
      const result = done(sandbox);
      if (result !== undefined) return result;
      if (performance.now() > deadline) {
        throw new ComputeTimeoutError(`sandbox ${id} is still ${sandbox?.status ?? 'gone'}, not ${goal}`);
      }
      await sleep(timing.pollMs);
    }
  };

  /** Waits for a sandbox that is on its way to `target`. */
  const reach = (client: DaytonaClient, ref: MachineRef, target: 'running' | 'paused'): Promise<Sandbox> =>
    until(client, ref.providerId, target, (sandbox) => {
      if (!sandbox) throw new MachineNotFoundError(ref);
      if (sandbox.status === target) return sandbox;
      if (observedState(sandbox.status) === 'stopped') throw new MachineNotRunningError(ref);
      return undefined;
    });

  const limitsOf = async ({ client, config }: Session, apiKey: string): Promise<Limits> => {
    const key = sha256(`${config.baseUrl} ${apiKey}`);
    const cached = limitsCache.get(key);
    if (cached && cached.until > performance.now()) return cached.limits;
    const { context } = CurrentKey.parse(await read(client, '/api-keys/current'));
    const limits = Limits.parse(await read(client, `/orgs/${encodeURIComponent(context.org_id)}/limits`));
    limitsCache.set(key, { limits, until: performance.now() + timing.limitsCacheMs });
    return limits;
  };

  const capabilities = async (ctx: ProviderContext): Promise<ComputeCapabilities> => {
    const parsed = parse(ctx);
    let limits: Limits = {};
    let harnesses: string[] | null = null;
    if ('session' in parsed) {
      const { config } = parsed.session;
      // A custom image may contain some already.
      if (config.image === undefined) harnesses = config.harnesses.map(({ kind }) => kind);
      // A key without permission to read limits is not a reason to stop.
      limits = await limitsOf(parsed.session, ctx.credentials['apiKey'] ?? '').catch(() => ({}));
    }
    return {
      isolation: 'microvm',
      pause: 'memory',
      maxLifetimeSeconds: limits.sandbox_timeout?.max_seconds ?? DEFAULT_LIMITS.timeoutSeconds,
      egressPolicy: true,
      nestedContainers: true,
      privateNetworks: false,
      desktop: true,
      idempotency: 'key',
      maxCpu: limits.sandbox_resources?.max_cores ?? DEFAULT_LIMITS.cores,
      maxMemoryMib: limits.sandbox_resources?.max_memory_mib ?? DEFAULT_LIMITS.memoryMib,
      harnesses,
    };
  };

  const backstopSeconds = async (ctx: ProviderContext, lifetimeDeadlineAt: Date): Promise<number> => {
    const { maxLifetimeSeconds } = await capabilities(ctx);
    return providerBackstopSeconds(
      { createdAt: lifetimeDeadlineAt, maxLifetimeSeconds: 0 },
      now(),
      maxLifetimeSeconds,
    );
  };

  const rearmBackstop = async (
    ctx: ProviderContext,
    ref: MachineRef,
    lifetimeDeadlineAt: Date,
  ): Promise<Backstop> => {
    const { client } = open(ctx);
    let refused: string | undefined;
    try {
      const { status } = await client.call(
        'PATCH',
        `/sandboxes/${encodeURIComponent(ref.providerId)}/lifecycle-policy`,
        {
          body: { timeout_seconds: await backstopSeconds(ctx, lifetimeDeadlineAt), on_timeout: 'delete' },
          idempotent: true,
          expect: [404],
        },
      );
      if (status === 404) throw new MachineNotFoundError(ref);
    } catch (error) {
      if (!(error instanceof ComputeRejectedError)) throw error;
      refused = error.message;
    }
    const sandbox = await find(client, ref.providerId);
    if (!sandbox) throw new MachineNotFoundError(ref);
    const timeoutAt = sandbox.lifecycle_policy?.timeout_at;
    return { firesAt: timeoutAt ? new Date(timeoutAt) : null, ...(refused !== undefined && { refused }) };
  };

  async function* search(client: DaytonaClient, labels: Record<string, string>): AsyncGenerator<Sandbox> {
    let cursor: string | null | undefined;
    do {
      const query = new URLSearchParams({ labels: JSON.stringify(labels), limit: String(PAGE) });
      if (cursor) query.set('cursor', cursor);
      const page = SearchPage.parse(await read(client, `/sandboxes/search?${query.toString()}`));
      yield* page.sandboxes;
      cursor = page.next_cursor;
    } while (cursor);
  }

  /** For a create that was repeated with other arguments, which Daytona refuses. */
  const findByKey = async (client: DaytonaClient, machineKey: string): Promise<string | null> => {
    const labels = { [MACHINE_LABEL]: machineKey, [PLATFORM_LABEL]: platformId };
    const deadline = performance.now() + timing.searchLagMs;
    for (;;) {
      for await (const { id } of search(client, labels)) {
        if (await find(client, id)) return id;
      }
      if (performance.now() > deadline) return null;
      await sleep(timing.pollMs);
    }
  };

  const remove = async (client: DaytonaClient, id: string): Promise<void> => {
    await client.call('DELETE', `/sandboxes/${encodeURIComponent(id)}`, {
      idempotent: true,
      expect: [404],
    });
    await until(client, id, 'deleted', (sandbox) => (sandbox ? undefined : true));
  };

  /** The address for commands and files. A sandbox may be running for a moment before it has one. */
  const findToolbox = async (client: DaytonaClient, ref: MachineRef): Promise<Look<string>> => {
    const sandbox = await find(client, ref.providerId);
    if (!sandbox) throw new MachineNotFoundError(ref);
    const { id, status, toolbox_proxy_url: url } = sandbox;
    const state = observedState(status);
    if (state === 'paused' || state === 'stopped') throw new MachineNotRunningError(ref, status);
    if (status !== 'running') return { missing: `Daytona says that it is ${status}` };
    if (!url) return { missing: 'Daytona does not name its toolbox address yet' };
    return { ready: `${url.replace(/\/$/, '')}/${encodeURIComponent(id)}` };
  };

  const shellOf = (client: DaytonaClient, toolbox: string): MachineShell => ({
    async run({ command, env }, timeoutMs) {
      const { json } = await client.call(
        'POST',
        `${toolbox}/processes?waitMs=${String(timeoutMs)}&logs=text`,
        {
          body: { kind: 'exec', shellCommand: command, env, user: 'root', cwd: '/', timeoutMs },
          timeoutMs: timeoutMs + 15_000,
        },
      );
      const { exitCode, reason, logs } = Process.parse(json);
      const output = (channel: string) =>
        (logs?.frames ?? []).flatMap((frame) => (frame.channel === channel ? [frame.data] : [])).join('');
      return { exitCode, reason, stdout: output('stdout'), stderr: output('stderr') };
    },
    async upload(path, content) {
      await client.call('POST', `${toolbox}/files/upload?path=${encodeURIComponent(path)}&atomic=true`, {
        form: () => {
          const form = new FormData();
          form.append('file', new Blob([content]), 'runtime.mjs');
          return form;
        },
        idempotent: true,
      });
    },
  });

  return {
    kind: 'daytona',
    capabilities,

    async validateProfile(ctx) {
      const parsed = parse(ctx);
      if ('problems' in parsed) return { ok: false, problems: parsed.problems };
      const { client, config } = parsed.session;
      const problems: string[] = [];
      let regions: z.infer<typeof Regions>['regions'];
      try {
        ({ regions } = Regions.parse(await read(client, '/regions')));
      } catch (error) {
        if (!(error instanceof ComputeRejectedError)) throw error;
        return { ok: false, problems: [`Daytona did not accept the API key: ${error.message}`] };
      }
      if (config.region !== undefined) {
        const region = regions.find(({ id }) => id === config.region);
        if (!region) problems.push(`region: Daytona has no region "${config.region}"`);
        else if (!region.available) problems.push(`region: "${config.region}" takes no new sandboxes`);
      }
      const { maxCpu, maxMemoryMib } = await capabilities(ctx);
      const limits = await limitsOf(parsed.session, ctx.credentials['apiKey'] ?? '').catch(
        (): Limits => ({}),
      );
      const maxDiskMib = limits.sandbox_resources?.max_disk_mib ?? Infinity;
      const atMost = (names: readonly (keyof DaytonaConfig)[], most: number, unit: string) => {
        for (const name of names) {
          if (Number(config[name] ?? 0) <= most) continue;
          problems.push(`${name}: at most ${String(most)} ${unit} on this account`);
        }
      };
      atMost(['cpu', 'cpuMax'], maxCpu, 'cores');
      atMost(['memoryMib', 'memoryMaxMib'], maxMemoryMib, 'MiB');
      atMost(['diskMib', 'diskMaxMib'], maxDiskMib, 'MiB');
      return problems.length === 0 ? { ok: true } : { ok: false, problems };
    },

    async create(ctx, { machineKey, lifetimeDeadlineAt }) {
      const { client, config } = open(ctx);
      const { region, image, networkPolicy, cpu, cpuMax, memoryMib, memoryMaxMib, diskMib, diskMaxMib } =
        config;
      const request = client.call('POST', '/sandboxes', {
        headers: { 'idempotency-key': machineKey },
        idempotent: true,
        // The key was used with other arguments: the backstop is shorter each time.
        expect: [409],
        expectMessage: /idempotency key/i,
        body: {
          labels: { [MACHINE_LABEL]: machineKey, [PLATFORM_LABEL]: platformId },
          persistent: true,
          cpu,
          memory_mib: memoryMib,
          ...(cpuMax !== undefined && { cores_max: cpuMax }),
          ...(memoryMaxMib !== undefined && { memory_max_mib: memoryMaxMib }),
          ...(diskMib !== undefined && { disk_mib: diskMib }),
          ...(diskMaxMib !== undefined && { disk_max_mib: diskMaxMib }),
          ...(region !== undefined && { region_id: region }),
          ...(image !== undefined && { image }),
          ...(networkPolicy && {
            network_policy: {
              ...(networkPolicy.blockAll !== undefined && { block_all: networkPolicy.blockAll }),
              ...(networkPolicy.allowDomains && { allow_domains: networkPolicy.allowDomains }),
              ...(networkPolicy.allowCidrs && { allow_cidrs: networkPolicy.allowCidrs }),
            },
          }),
          lifecycle_policy: {
            timeout_seconds: await backstopSeconds(ctx, lifetimeDeadlineAt),
            on_timeout: 'delete',
            // The platform decides about idling. This overrides defaults of the Daytona project.
            idle_expiry_seconds: -1,
            wake_on_request: false,
          },
          wait_seconds: 0,
        },
      });
      const { status, json } = await request.catch((error: unknown) => {
        throw limitOf(error);
      });
      const id = status === 409 ? await findByKey(client, machineKey) : Created.parse(json).id;
      if (id === null) {
        throw new ComputeTimeoutError(`Daytona knows machine ${machineKey} but does not list it yet`);
      }
      const failure = await until(client, id, 'running', (sandbox) => {
        if (!sandbox) return 'it was deleted while it started';
        if (sandbox.status === 'failed' || sandbox.status === 'lost') return sandbox.error ?? sandbox.status;
        return observedState(sandbox.status) === 'created' ? undefined : '';
      });
      if (failure !== '') {
        await remove(client, id);
        throw new ComputeRejectedError(`Daytona could not start the sandbox: ${failure}`);
      }
      return { machineKey, providerId: id };
    },

    async get(ctx, ref) {
      const sandbox = await find(open(ctx).client, ref.providerId);
      return sandbox && observe(sandbox, ref.machineKey);
    },

    async size(ctx, ref) {
      const sandbox = await find(open(ctx).client, ref.providerId);
      const { cpu, cores_max: cores, memory_mib: guaranteedMib, memory_max_mib: memoryMib } = sandbox ?? {};
      if (!cores || !memoryMib) return null;
      return {
        vcpus: cores * VCPUS_PER_CORE,
        memoryMib,
        diskMib: sandbox?.disk_max_mib ?? null,
        ...(cpu &&
          guaranteedMib && { guaranteed: { vcpus: cpu * VCPUS_PER_CORE, memoryMib: guaranteedMib } }),
      };
    },

    async *list(ctx) {
      for await (const sandbox of search(open(ctx).client, { [PLATFORM_LABEL]: platformId })) {
        const machineKey = sandbox.labels?.[MACHINE_LABEL];
        const observation = machineKey === undefined ? null : observe(sandbox, machineKey);
        if (observation) yield observation;
      }
    },

    async pause(ctx, ref) {
      const { client } = open(ctx);
      const sandbox = await find(client, ref.providerId);
      if (!sandbox) throw new MachineNotFoundError(ref);
      if (sandbox.status === 'running') {
        const path = `/sandboxes/${encodeURIComponent(ref.providerId)}/pause`;
        // 404 and 409: it changed meanwhile, which the wait below finds out.
        await client.call('POST', path, { expect: [404, 409] });
      } else if (observedState(sandbox.status) === 'created') {
        throw new MachineNotRunningError(ref);
      }
      await reach(client, ref, 'paused');
    },

    async resume(ctx, ref, lifetimeDeadlineAt) {
      const { client } = open(ctx);
      let sandbox = await find(client, ref.providerId);
      if (sandbox?.status === 'pausing') sandbox = await reach(client, ref, 'paused');
      if (sandbox?.status === 'paused') {
        const path = `/sandboxes/${encodeURIComponent(ref.providerId)}/resume`;
        await client.call('POST', path, { expect: [404, 409] });
      }
      await reach(client, ref, 'running');
      // Daytona starts its timer again from the beginning on every resume.
      return rearmBackstop(ctx, ref, lifetimeDeadlineAt);
    },

    destroy: (ctx, ref) => remove(open(ctx).client, ref.providerId),

    rearmBackstop,

    async bootstrap(ctx, ref, boot) {
      const { client, config } = open(ctx);
      const bundle = await loadBundle();
      const toolbox = await whenReady(ref, () => findToolbox(client, ref), timing);
      return withWait(await installRuntime(shellOf(client, toolbox.value), bundle, config, boot), toolbox);
    },
  };
}

function observe(sandbox: Sandbox, machineKey: string): MachineObservation | null {
  const state = observedState(sandbox.status);
  return (
    state && {
      ref: { machineKey, providerId: sandbox.id },
      state,
      createdAt: sandbox.created_at ? new Date(sandbox.created_at) : new Date(),
    }
  );
}
