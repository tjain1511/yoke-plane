import {
  CreateConnector,
  type HarnessKind,
  KeepMachineSignIn,
  type KeptMachineSignIn,
  type MachineSignIn,
  type MachineSignIns,
  NAMES_OF_HARNESSES,
  type ServerOAuth,
  type Session,
} from '@yoke/contracts';
import {
  createConnector,
  listConnectors,
  listSessionConnectors,
  lockConnector,
  type StoredGrant,
  type TenantContext,
} from '@yoke/db';
import type { ResolvedSettings } from '@yoke/domain';
import type { FoundSignIn, MachineSignInReader, ServerSignIns } from '@yoke/harness-adapters';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { endCommands, openForCommands, runCommand } from '../access/command.ts';
import type { AccessHub } from '../access/hub.ts';
import { signedIn } from '../auth/authenticate.ts';
import { addressKindOf } from '../connector-address.ts';
import { grantConnectors, personalConnectorRefused } from '../connectors.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { serverSignInsOf } from '../harness-access.ts';
import { type HarnessConnector, isForHarness } from '../harness-connectors.ts';
import {
  keepClient,
  refreshHarnessTools,
  requireOffered,
  storeHarnessSignIn,
} from '../harness-sign-in-store.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { runInTenant, sessionIdOf, stayMember, type TenantCall, writableSession } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { loadSettings } from '../settings.ts';
import { audit } from './connectors.ts';

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'secrets'>;

const NOT_KEPT: Record<NonNullable<MachineSignIn['problem']>, string> = {
  not_renewable: 'the server gave nothing to renew this sign-in with, so it would end soon',
  needs_more: 'the server gets more than an address on the machine, which a connector cannot send',
};

interface Opened {
  ctx: TenantContext;
  grant: StoredGrant;
  harness: HarnessKind;
  reader: MachineSignInReader;
}

/**
 * Sign-ins to MCP servers that a person made by hand on the machine of their session, with the program of its
 * harness. They can keep one, for all their sessions with the harness (ADR 0053). Only when they ask for it,
 * one at a time: nothing else ever takes a credential from a machine. Takes no `Idempotency-Key`.
 */
export function registerMachineSignInRoutes(app: FastifyInstance, deps: Deps, hub: AccessHub): void {
  const { config } = deps;

  /** The caller's own session, and their own hand on its machine. */
  const asked = async (call: TenantCall): Promise<{ session: Session; settings: ResolvedSettings }> => {
    const session = await writableSession(call, sessionIdOf(call.request), 'connector.manage_own');
    if (session.ownerUserId !== call.ctx.userId) {
      throw new ApiError('forbidden', 'only the owner of a session can keep its sign-ins');
    }
    const settings = await loadSettings(call.trx, call.ctx, config, { projectId: session.projectId });
    requireOffered(config, settings, [session.harness]);
    return { session, settings };
  };

  async function onMachine<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    work: (opened: Opened, run: (command: string) => Promise<string>) => Promise<T>,
  ): Promise<T> {
    const opened = await runInTenant(deps, request, reply, async (call) => {
      await stayMember(call);
      const webSessionId = signedIn(request).id;
      const { session } = await asked(call);
      const grant = await openForCommands(call, config, { sessionId: session.id, webSessionId });
      const { harness } = session;
      return { ctx: call.ctx, grant, harness, reader: serverSignInsOf(harness).onMachine };
    });
    try {
      return await work(opened, (command) => runCommand(hub, opened.ctx, opened.grant, command));
    } finally {
      await endCommands(deps, opened.ctx, opened.grant);
    }
  }

  app.get('/sessions/:sessionId/machine-sign-ins', (request, reply): Promise<MachineSignIns> => {
    signedIn(request);
    return onMachine(request, reply, async ({ reader }, run) => ({
      items: reader
        .parseList(await run(reader.list))
        .map(({ name, url, place, problem }) => ({ name, url, place, problem })),
    }));
  });

  app.post('/sessions/:sessionId/machine-sign-ins', async (request, reply): Promise<KeptMachineSignIn> => {
    signedIn(request);
    const wanted = parse(KeepMachineSignIn, request.body);
    const kept = await onMachine(request, reply, async ({ harness, reader }, run) => {
      const isWanted = ({ name, url, place }: FoundSignIn) =>
        name === wanted.name && url === wanted.url && place === wanted.place;
      const signIn = reader.parseList(await run(reader.list)).find(isWanted);
      if (!signIn) throw notFound('sign-in');
      if (signIn.problem) throw new ApiError('validation_failed', NOT_KEPT[signIn.problem]);
      const output = await run(reader.take(signIn));
      const client = await registeredClient(serverSignInsOf(harness), signIn, output);
      return runInTenant(deps, request, reply, async (call) => {
        await stayMember(call);
        const { session, settings } = await asked(call);
        const { connector, created } = await connectorFor(call, settings, harness, signIn, session.id);
        const credential = reader.parseTaken(output, signIn, connector.name);
        if (credential === undefined) throw notFound('sign-in');
        if (client) await keepClient(deps, call, connector, client);
        await storeHarnessSignIn(deps, call, { connector, harness, credential, via: 'machine' });
        const given = await listSessionConnectors(call.trx, call.ctx, session.id);
        if (!given.some(({ id, name }) => id === connector.id || name === connector.name)) {
          const ids = [...given.flatMap(({ id, plugin }) => (plugin ? [] : [id])), connector.id];
          await grantConnectors(call, config, session.id, ids);
        }
        return { ctx: call.ctx, connector, harness, created };
      });
    });
    await refreshHarnessTools(deps, kept.ctx, kept.connector, kept.harness).catch((error: unknown) => {
      request.log.warn({ err: error }, 'could not list the tools of a connector after a sign-in was kept');
    });
    return { connectorId: kept.connector.id, created: kept.created };
  });

  /**
   * The client that somebody registered at the server by hand, if this sign-in belongs to one. Nothing is
   * created before this: without its client the sign-in would end at its first renewal.
   */
  async function registeredClient(
    signIns: ServerSignIns,
    signIn: FoundSignIn,
    output: string,
  ): Promise<ServerOAuth['client']> {
    const credential = signIns.onMachine.parseTaken(output, signIn, signIn.name);
    if (credential === undefined) throw notFound('sign-in');
    const allowPrivate = config.YOKE_ALLOW_PRIVATE_CONNECTORS;
    // A connector with such an address is refused later, with its own reason.
    if (!allowPrivate && !signIn.url.startsWith('https:')) return null;
    if ((await addressKindOf(signIn.url, allowPrivate)) !== 'own_application') return null;
    const client = signIns.clientOf(credential);
    if (client) return client;
    throw new ApiError(
      'validation_failed',
      'the machine does not say which client ID this sign-in belongs to, so it could not be renewed here; add a connector with a client ID of your own instead',
    );
  }

  /** One for the same address that the person can use, or a new one of their own. Locked. */
  async function connectorFor(
    call: TenantCall,
    settings: ResolvedSettings,
    harness: HarnessKind,
    { name: wanted, url }: FoundSignIn,
    sessionId: string,
  ): Promise<{ connector: HarnessConnector; created: boolean }> {
    const { trx, ctx, now } = call;
    const usable = await listConnectors(trx, ctx);
    const given = new Set((await listSessionConnectors(trx, ctx, sessionId)).map(({ id }) => id));
    const fitting = usable
      .filter(isForHarness)
      .filter((one) => one.url === url && one.auth === 'oauth' && one.harnesses.includes(harness))
      .filter(({ disabledAt }) => disabledAt === null)
      .sort((a, b) => Number(given.has(b.id)) - Number(given.has(a.id)));
    for (const { id } of fitting) {
      const connector = await lockConnector(trx, ctx, id);
      if (connector && isForHarness(connector)) return { connector, created: false };
    }
    const allowed = settings['connector.allowPersonal'];
    if (!allowed.value) throw personalConnectorRefused(allowed);
    const taken = new Set(usable.map(({ name }) => name));
    const name = freeName(wanted, taken);
    // What a machine says is checked like what a person enters.
    const input = CreateConnector.safeParse({
      ...{ scope: 'personal', transport: 'http', name, displayName: wanted, url },
      ...{ auth: 'oauth', credentialMode: 'per_user', harnesses: [harness] },
    }).data;
    const isSafe = config.YOKE_ALLOW_PRIVATE_CONNECTORS || url.startsWith('https:');
    if (input?.transport !== 'http' || !isSafe) {
      throw new ApiError('validation_failed', 'there cannot be a connector with this address');
    }
    const policy = {
      defaultEffect: settings['connector.defaultEffect'].value,
      allowReadOnly: false,
      locked: false,
    };
    const made = await createConnector(trx, ctx, {
      ...{ ownerUserId: ctx.userId, name, displayName: input.displayName, transport: 'http', url: input.url },
      ...{ command: null, args: [], environment: {}, auth: 'oauth', headerName: null },
      ...{ credentialVariable: null, credentialMode: 'per_user', harnesses: [harness], policy, now },
    });
    if (!made.ok || !isForHarness(made.value)) {
      throw new ApiError('conflict', 'a connector with this name already exists');
    }
    const detail = {
      name,
      scope: 'personal',
      transport: 'http',
      auth: 'oauth',
      harnesses: [harness],
      policy,
    };
    await audit(call, 'create', made.value.id, { ...detail, via: 'machine' });
    return { connector: made.value, created: true };
  }
}

/** A name that a connector can have, like the one on the machine. */
function freeName(wanted: string, taken: ReadonlySet<string>): string {
  const base = wanted
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 20)
    .replace(/^-+|-+$/g, '');
  const isFree = (name: string) => name !== '' && !taken.has(name) && !NAMES_OF_HARNESSES.includes(name);
  if (isFree(base)) return base;
  for (let count = 2; ; count++) {
    const name = `${base || 'server'}-${String(count)}`;
    if (isFree(name)) return name;
  }
}
