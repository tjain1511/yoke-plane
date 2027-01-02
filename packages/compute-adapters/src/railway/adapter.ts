import { setTimeout as sleep } from 'node:timers/promises';
import { providerBackstopSeconds } from '@yoke/domain';
import { z } from 'zod';
import type {
  Backstop,
  ComputeAdapter,
  ComputeCapabilities,
  MachineObservation,
  ObservedMachineState,
  ProviderContext,
} from '../adapter.ts';
import { installRuntime, runtimeBundleLoader, sha256 } from '../bootstrap.ts';
import { type Look, whenReady, withWait } from '../ready.ts';
import {
  beyondLimit,
  ComputeRejectedError,
  ComputeTimeoutError,
  ComputeUnsupportedError,
  MachineNotFoundError,
  MachineNotRunningError,
} from '../errors.ts';
import { RailwayClient } from './client.ts';
import { RailwayConfig } from './config.ts';

export interface RailwayAdapterOptions {
  /**
   * Marks this installation's machines. Two installations that share a Railway environment and this
   * value would destroy each other's machines as orphans, so there is no default.
   */
  platformId: string;
  /** The self-contained runtime, built by `pnpm --filter @yoke/runtime build`. For `bootstrap`. */
  runtimeBundle?: string;
  now?: () => Date;
  /** For tests. Replaces the address of Railway. */
  baseUrl?: string;
  /** For tests. */
  timing?: Partial<RailwayTiming>;
}

export interface RailwayTiming {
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
  /** How long a new machine may be missing from the list. */
  searchLagMs: number;
  cacheMs: number;
}

const TIMING: RailwayTiming = {
  callTimeoutMs: 30_000,
  retryDelayMs: 500,
  pollMs: 1_000,
  transitionMs: 120_000,
  readyMs: 30_000,
  searchLagMs: 20_000,
  cacheMs: 600_000,
};
const PAGE = 100;

const SandboxNode = z.object({
  id: z.string(),
  name: z.string().nullable(),
  status: z.string(),
  createdAt: z.string(),
  failureReason: z.string().nullish(),
  destroyAfterIdleMinutes: z.number().nullish(),
});
type SandboxNode = z.infer<typeof SandboxNode>;
const FIELDS = 'id name status createdAt failureReason destroyAfterIdleMinutes';

const One = z.object({ sandbox: SandboxNode.nullable() });
const Created = z.object({ sandboxCreate: z.object({ id: z.string() }) });
const Page = z.object({
  sandboxes: z.object({
    edges: z.array(z.object({ node: SandboxNode })),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
  }),
});
const Project = z.object({
  project: z.object({
    environments: z.object({
      edges: z.array(z.object({ node: z.object({ id: z.string(), name: z.string() }) })),
    }),
    subscriptionPlanLimit: z.unknown(),
  }),
});
/** The part of the plan's limits that concerns sandboxes. Railway does not document its shape. */
const PlanLimits = z.object({
  vms: z.object({
    cpu: z.number(),
    memoryBytes: z.number(),
    /** What a sandbox gets that asks for nothing. */
    sandboxDefaultCpu: z.number().optional(),
    sandboxDefaultMemoryBytes: z.number().optional(),
  }),
  sandboxes: z.object({ maxIdleTimeoutMinutes: z.number().int().positive() }),
});

interface Limits {
  cpu: number;
  memoryMib: number;
  idleMinutes: number;
  defaultCpu?: number | undefined;
  defaultMemoryMib?: number | undefined;
}
/** Of the trial plan, as Railway reported them on 2026-12-29. Used when it does not say. */
const DEFAULT_LIMITS: Limits = { cpu: 2, memoryMib: 1907, idleMinutes: 43_200 };

const MIB = 1024 * 1024;
/** Railway counts in decimal gigabytes. */
const GB = 1_000_000_000;

/** `DESTROYING` still counts as existing. An unknown status reads as `running`, on which nobody acts. */
function observedState(status: string): ObservedMachineState | null {
  switch (status) {
    case 'CREATING':
      return 'created';
    // Its processes are gone, and Railway cannot be asked to put one to sleep: nobody meant this.
    case 'SLEEPING':
    case 'FAILED':
    case 'DESTROYING':
      return 'stopped';
    case 'DESTROYED':
      return null;
    default:
      return 'running';
  }
}

interface ProjectInfo {
  environments: { id: string; name: string }[];
  limits: Limits;
}
interface Session {
  client: RailwayClient;
  config: RailwayConfig;
  token: string;
}

/**
 * Machines on Railway sandboxes: virtual machines of their own (Cloud Hypervisor). They cannot be
 * paused on request, so an idle one is destroyed.
 *
 * Railway has no lifetime setting. The backstop is its timer for idle sandboxes, for which only calls
 * to Railway count as activity, not work inside. It starts again with every such call.
 */
export function createRailwayAdapter(options: RailwayAdapterOptions): ComputeAdapter {
  const { platformId, baseUrl = 'https://backboard.railway.com' } = options;
  const timing = { ...TIMING, ...options.timing };
  const now = options.now ?? (() => new Date());
  const loadBundle = runtimeBundleLoader(options.runtimeBundle);
  const projects = new Map<string, { info: ProjectInfo; until: number }>();
  const names = machineNames(platformId);

  /** The problems never repeat a value, because one may have been put in the wrong field. */
  const parse = ({ profile, credentials }: ProviderContext): Session | { problems: string[] } => {
    const config = RailwayConfig.safeParse(profile.config);
    const problems = (config.error?.issues ?? []).map(
      ({ path, message }) => `${path.join('.') || 'configuration'}: ${message}`,
    );
    const token = credentials['token'];
    if (!token) problems.push('no workspace token is configured for this provider profile');
    if (!config.success || !token) return { problems };
    const { callTimeoutMs, retryDelayMs } = timing;
    const client = new RailwayClient({ baseUrl, token, timeoutMs: callTimeoutMs, retryDelayMs });
    return { client, config: config.data, token };
  };

  const open = (ctx: ProviderContext): Session => {
    const session = parse(ctx);
    if ('problems' in session) throw new ComputeRejectedError(session.problems.join('; '));
    return session;
  };

  const projectInfo = async ({ client, config, token }: Session): Promise<ProjectInfo> => {
    const key = sha256(`${config.projectId} ${token}`);
    const cached = projects.get(key);
    if (cached && cached.until > performance.now()) return cached.info;
    const { project } = await client.graphql(
      Project,
      'query($id: String!) { project(id: $id) { subscriptionPlanLimit environments { edges { node { id name } } } } }',
      { id: config.projectId },
    );
    const { data } = PlanLimits.safeParse(project.subscriptionPlanLimit);
    const info: ProjectInfo = {
      environments: project.environments.edges.map(({ node }) => node),
      limits: data
        ? {
            cpu: data.vms.cpu,
            memoryMib: Math.floor(data.vms.memoryBytes / MIB),
            idleMinutes: data.sandboxes.maxIdleTimeoutMinutes,
            defaultCpu: data.vms.sandboxDefaultCpu,
            defaultMemoryMib:
              data.vms.sandboxDefaultMemoryBytes && Math.floor(data.vms.sandboxDefaultMemoryBytes / MIB),
          }
        : DEFAULT_LIMITS,
    };
    projects.set(key, { info, until: performance.now() + timing.cacheMs });
    return info;
  };

  const environmentOf = async (session: Session): Promise<string> => {
    const { environment, environmentId } = session.config;
    if (environmentId !== undefined) return environmentId;
    const { environments } = await projectInfo(session);
    const found = environments.find(({ name }) => name === environment);
    if (!found) throw new ComputeRejectedError('environment: the project has no environment with this name');
    return found.id;
  };

  /** Null when it is gone, and for a sandbox that is not ours. */
  const find = async (session: Session, id: string): Promise<SandboxNode | null> => {
    const { sandbox } = await session.client.graphql(
      One,
      `query($environment: String!, $id: String!) { sandbox(environmentId: $environment, id: $id) { ${FIELDS} } }`,
      { environment: await environmentOf(session), id },
    );
    if (!sandbox || sandbox.status === 'DESTROYED') return null;
    return names.keyOf(sandbox.name) === null ? null : sandbox;
  };

  async function* search(session: Session): AsyncGenerator<SandboxNode & { machineKey: string }> {
    const environment = await environmentOf(session);
    let after: string | null | undefined = null;
    do {
      const page: z.infer<typeof Page> = await session.client.graphql(
        Page,
        'query($environment: String!, $first: Int!, $after: String) { ' +
          'sandboxes(environmentId: $environment, active: true, first: $first, after: $after) { ' +
          `edges { node { ${FIELDS} } } pageInfo { hasNextPage endCursor } } }`,
        { environment, first: PAGE, after },
      );
      const { edges, pageInfo } = page.sandboxes;
      for (const { node } of edges) {
        const machineKey = names.keyOf(node.name);
        if (machineKey !== null && node.status !== 'DESTROYED') yield { ...node, machineKey };
      }
      after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
      // Whoever cleans up must not take a part of the list for all of it.
      if (pageInfo.hasNextPage && !after) {
        throw new ComputeTimeoutError('Railway did not say where the next page of sandboxes starts');
      }
    } while (after);
  }

  /** Oldest first. */
  const findByKey = async (session: Session, machineKey: string): Promise<SandboxNode[]> => {
    const found: SandboxNode[] = [];
    for await (const sandbox of search(session)) if (sandbox.machineKey === machineKey) found.push(sandbox);
    return found.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  };

  /** Looks until `done` returns something other than undefined. */
  const until = async <T>(goal: string, limitMs: number, done: () => Promise<T | undefined>): Promise<T> => {
    const deadline = performance.now() + limitMs;
    for (;;) {
      const result = await done();
      if (result !== undefined) return result;
      if (performance.now() > deadline) throw new ComputeTimeoutError(goal);
      await sleep(timing.pollMs);
    }
  };

  const remove = async (session: Session, id: string): Promise<void> => {
    if (!(await find(session, id))) return;
    const environment = await environmentOf(session);
    await session.client.graphql(
      z.unknown(),
      'mutation($environment: String!, $id: String!) { sandboxDestroy(environmentId: $environment, id: $id) { id status } }',
      { environment, id },
    );
    await until(`sandbox ${id} is still there`, timing.transitionMs, async () =>
      (await find(session, id)) ? undefined : true,
    );
  };

  const capabilities = async (ctx: ProviderContext): Promise<ComputeCapabilities> => {
    const session = parse(ctx);
    const known = 'problems' in session ? undefined : session;
    // A token that may not read limits is not a reason to stop.
    const limits = (known && (await projectInfo(known).catch(() => undefined))?.limits) ?? DEFAULT_LIMITS;
    return {
      isolation: 'microvm',
      pause: 'none',
      maxLifetimeSeconds: limits.idleMinutes * 60,
      egressPolicy: false,
      nestedContainers: true,
      privateNetworks: false,
      desktop: true,
      idempotency: 'unique-name',
      maxCpu: limits.cpu,
      maxMemoryMib: limits.memoryMib,
      // The default image has some for root only. An image of one's own may have some for everyone.
      harnesses:
        known && known.config.image === undefined ? known.config.harnesses.map(({ kind }) => kind) : null,
    };
  };

  /** Rounded up, because Railway counts in minutes. */
  const backstopMinutes = async (ctx: ProviderContext, lifetimeDeadlineAt: Date): Promise<number> => {
    const { maxLifetimeSeconds } = await capabilities(ctx);
    const machine = { createdAt: lifetimeDeadlineAt, maxLifetimeSeconds: 0 };
    return Math.ceil(providerBackstopSeconds(machine, now(), maxLifetimeSeconds) / 60);
  };

  return {
    kind: 'railway',
    capabilities,

    async validateProfile(ctx) {
      const session = parse(ctx);
      if ('problems' in session) return { ok: false, problems: session.problems };
      const { config, client } = session;
      const problems: string[] = [];
      try {
        const { limits, environments } = await projectInfo(session);
        if (
          config.environmentId !== undefined &&
          !environments.some(({ id }) => id === config.environmentId)
        ) {
          problems.push('environmentId: the project has no environment with this ID');
        } else {
          // Reading is all that can be tried without making a sandbox.
          const environment = await environmentOf(session);
          await client.graphql(
            z.unknown(),
            'query($environment: String!) { sandboxes(environmentId: $environment, first: 1) { edges { node { id } } } }',
            { environment },
          );
        }
        if (config.cpu !== undefined && config.cpu > limits.cpu) {
          problems.push(`cpu: at most ${String(limits.cpu)} on this plan`);
        }
        if (config.memoryMib !== undefined && config.memoryMib > limits.memoryMib) {
          problems.push(`memoryMib: at most ${String(limits.memoryMib)} MiB on this plan`);
        }
      } catch (error) {
        if (!(error instanceof ComputeRejectedError)) throw error;
        problems.push(error.message);
      }
      return problems.length === 0 ? { ok: true } : { ok: false, problems };
    },

    async create(ctx, { machineKey, lifetimeDeadlineAt }) {
      const session = open(ctx);
      const { client, config } = session;
      const name = names.nameOf(machineKey);
      let [sandbox] = await findByKey(session, machineKey);
      if (!sandbox) {
        const { region, image, cpu, memoryMib } = config;
        const input = {
          environmentId: await environmentOf(session),
          name,
          // The default. No domains either: nothing reaches the machine except through Railway's API.
          networkIsolation: 'ISOLATED',
          destroyAfterIdleMinutes: await backstopMinutes(ctx, lifetimeDeadlineAt),
          ...(region !== undefined && { region }),
          ...(image !== undefined && { image }),
          resources: {
            ...(cpu !== undefined && { cpu }),
            ...(memoryMib !== undefined && { memoryGB: (memoryMib * MIB) / GB }),
          },
        };
        try {
          await client.graphql(
            Created,
            'mutation($input: SandboxCreateInput!) { sandboxCreate(input: $input) { id } }',
            { input },
          );
        } catch (error) {
          // Another attempt was faster, or an answer got lost. The list tells which sandbox it is.
          if (!(error instanceof ComputeRejectedError)) throw error;
          const [, tooLarge] = /: ((?:cpu|memoryGB) must be .*)$/s.exec(error.message) ?? [];
          if (tooLarge !== undefined) throw beyondLimit('Railway', tooLarge);
          if (!/already exists/i.test(error.message)) throw error;
        }
        // Railway refuses a second sandbox with this name. Should there be two all the same, every
        // attempt keeps the same one.
        const [kept, ...duplicates] = await until(
          `Railway does not list machine ${machineKey} yet`,
          timing.searchLagMs,
          async () => {
            const found = await findByKey(session, machineKey);
            return found.length > 0 ? found : undefined;
          },
        );
        for (const { id } of duplicates) await remove(session, id);
        sandbox = kept;
      }
      if (!sandbox) throw new ComputeTimeoutError(`Railway does not list machine ${machineKey} yet`);
      const { id } = sandbox;
      const failure = await until(`sandbox ${id} does not run yet`, timing.transitionMs, async () => {
        const current = await find(session, id);
        if (!current) return 'it was destroyed while it started';
        if (current.status === 'FAILED') return current.failureReason ?? 'unknown reason';
        return current.status === 'CREATING' ? undefined : '';
      });
      if (failure !== '') {
        await remove(session, id);
        throw new ComputeRejectedError(`Railway could not start the sandbox: ${failure}`);
      }
      return { machineKey, providerId: id };
    },

    async get(ctx, ref) {
      const sandbox = await find(open(ctx), ref.providerId);
      return sandbox && observe(sandbox, ref.machineKey);
    },

    /** Railway does not say it of a sandbox, so this is what was asked for, or what the plan gives. */
    async size(ctx) {
      const session = open(ctx);
      const { limits } = await projectInfo(session);
      const vcpus = session.config.cpu ?? limits.defaultCpu;
      const memoryMib = session.config.memoryMib ?? limits.defaultMemoryMib;
      return vcpus && memoryMib ? { vcpus, memoryMib, diskMib: null } : null;
    },

    async *list(ctx) {
      for await (const sandbox of search(open(ctx))) {
        const observation = observe(sandbox, sandbox.machineKey);
        if (observation) yield observation;
      }
    },

    pause: () => Promise.reject(new ComputeUnsupportedError(NO_PAUSE)),
    resume: () => Promise.reject(new ComputeUnsupportedError(NO_PAUSE)),

    destroy: (ctx, ref) => remove(open(ctx), ref.providerId),

    /** The length of the timer is fixed when the sandbox is made. This starts it from the beginning. */
    async rearmBackstop(ctx, ref): Promise<Backstop> {
      const session = open(ctx);
      const sandbox = await find(session, ref.providerId);
      if (!sandbox) throw new MachineNotFoundError(ref);
      await session.client.graphql(
        z.unknown(),
        'mutation($environment: String!, $id: String!) { sandboxHeartbeat(environmentId: $environment, id: $id) { id } }',
        { environment: await environmentOf(session), id: ref.providerId },
      );
      const minutes = sandbox.destroyAfterIdleMinutes;
      return { firesAt: minutes ? new Date(now().getTime() + minutes * 60_000) : null };
    },

    async bootstrap(ctx, ref, boot) {
      const session = open(ctx);
      const bundle = await loadBundle();
      const running = await whenReady(
        ref,
        async (): Promise<Look<true>> => {
          const sandbox = await find(session, ref.providerId);
          if (!sandbox) throw new MachineNotFoundError(ref);
          const { status } = sandbox;
          // A command would wake a sleeping one.
          if (observedState(status) === 'stopped') throw new MachineNotRunningError(ref, status);
          return status === 'RUNNING' ? { ready: true } : { missing: `Railway says that it is ${status}` };
        },
        timing,
      );
      const shell = session.client.shell(await environmentOf(session), ref.providerId);
      return withWait(await installRuntime(shell, bundle, session.config, boot), running);
    },
  };
}

const NO_PAUSE = 'Railway cannot pause a sandbox on request';

/**
 * Sandboxes have no labels, so the name says whose they are: a hash of the platform ID, because names
 * have at most 63 characters, then the machine key with a dot for its colon.
 */
function machineNames(platformId: string) {
  const prefix = `yoke-${sha256(platformId).slice(0, 10)}-`;
  return {
    nameOf(machineKey: string): string {
      const name = prefix + machineKey.replace(':', '.');
      if (!/^[\w-]+:[\w-]+$/.test(machineKey) || name.length > 63) {
        throw new ComputeRejectedError(`Railway cannot name a sandbox after the machine key ${machineKey}`);
      }
      return name;
    },
    /** Null for a sandbox of anybody else. */
    keyOf: (name: string | null): string | null =>
      name?.startsWith(prefix) ? name.slice(prefix.length).replace('.', ':') : null,
  };
}

function observe(sandbox: SandboxNode, machineKey: string): MachineObservation | null {
  const state = observedState(sandbox.status);
  return (
    state && {
      ref: { machineKey, providerId: sandbox.id },
      state,
      createdAt: new Date(sandbox.createdAt),
    }
  );
}
