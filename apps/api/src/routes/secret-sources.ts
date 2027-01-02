import { AddressNotAllowedError, checkPublicUrl } from '@yoke/config';
import {
  AwsAccountId,
  type AwsAccountList,
  type AwsRoleList,
  type ConnectionScope,
  CreateSecretBinding,
  CreateSecretSource,
  deliveredVariables,
  Id,
  type NetworkPeerList,
  PutSecretSourceConfiguration,
  PutSessionSecretBindings,
  type SecretBindingList,
  SecretBindingQuery,
  type SecretDelivery,
  type SecretSourceConfig,
  type SecretSourceList,
  type SecretSourceView,
  UpdateSecretSource,
  usesIdentity,
} from '@yoke/contracts';
import {
  clearSecretSourceFailures,
  countSessionsWithoutSource,
  createSecretBinding,
  createSecretSource,
  getProject,
  listAwsSignIns,
  listNetworkPeers,
  listSecretBindings,
  listSecretSources,
  listUserRefs,
  lockSecretSources,
  recordSecretSourceCheck,
  removeSecretBinding,
  removeSecretSource,
  replaceSecretSourceConfig,
  type SecretBinding,
  type SecretSourceRecord,
  updateSecretSource,
} from '@yoke/db';
import { allows, bindingConflict, type Permission } from '@yoke/domain';
import { identitySubject, SecretUnavailableError } from '@yoke/secrets';
import { AWS_FIELDS, greetWireGuardServer, SourceError } from '@yoke/secrets/sources';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { type AwsSignIns, awsSignInView, type SignOut } from '../aws-sign-ins.ts';
import { credentialView } from '../credential-view.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError, notFound } from '../http/errors.ts';
import {
  readableSession,
  requirePermission,
  runInTenant,
  sessionIdOf,
  type TenantCall,
  type TenantRoutes,
  writableSession,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import {
  sessionNetworks,
  setNetworkPeers,
  updateMachinesOf,
  updateSessionNetworks,
} from '../private-networks.ts';
import { bindingViews, chooseSecretBindings, sessionBindings } from '../secret-bindings.ts';
import type { SecretLeases } from '../secret-leases.ts';
import { unavailable } from '../session-secrets.ts';
import { loadSettings, refusedBy } from '../settings.ts';
import type { SourceReader } from '../source-reader.ts';
import { identityIssuerUrl } from './identity.ts';

const SourceParams = z.object({ sourceId: Id });
const AccountParams = z.object({ accountId: AwsAccountId });
const BindingParams = z.object({ bindingId: Id });

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'secrets'>;

/**
 * Where secrets of sessions come from, and which sessions get them. Routes that take a credential take
 * no `Idempotency-Key`: its record would hold a hash of the credential.
 */
export function registerSecretSourceRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: Deps,
  reader: SourceReader,
  awsSignIns: AwsSignIns,
  leases: SecretLeases,
): void {
  const { config, secrets } = deps;
  const issuer = identityIssuerUrl(config);
  const reachable = isPublicHttps(issuer);

  const viewOf = async (
    { trx, ctx, now }: TenantCall,
    source: SecretSourceRecord,
    bindings: readonly SecretBinding[],
    without: ReadonlyMap<string, number>,
  ): Promise<SecretSourceView> => {
    const { credentialSecretId, config: settings } = source;
    const secret = credentialSecretId === null ? null : await secrets.describe(trx, ctx, credentialSecretId);
    const [signIn] =
      settings.kind === 'aws_sso' ? await listAwsSignIns(trx, ctx, { sourceId: source.id }) : [];
    const users = signIn ? await listUserRefs(trx, ctx, [signIn.userId]) : undefined;
    const subject = identitySubject({ organizationId: ctx.organizationId, sourceId: source.id });
    return {
      id: source.id,
      name: source.name,
      scope: scopeOf(source),
      projectId: source.projectId,
      status: source.disabledAt ? 'disabled' : 'active',
      required: source.required,
      config: settings,
      version: source.version,
      credential: secret ? credentialView(secret) : null,
      identity:
        (settings.kind === 'vault' || settings.kind === 'aws_role') && usesIdentity(settings)
          ? { issuer, subject, audience: settings.audience, reachable }
          : null,
      signIn: signIn ? awsSignInView(signIn, users?.get(signIn.userId) ?? null, ctx.userId, now) : null,
      lastUsedAt: source.lastUsedAt?.toISOString() ?? null,
      validation: { checkedAt: source.checkedAt?.toISOString() ?? null, problem: source.problem },
      failure: source.failure && {
        since: source.failure.since.toISOString(),
        code: source.failure.code,
        problem: source.failure.reason,
        sessions: without.get(source.id) ?? 0,
      },
      bindings: bindings.filter(({ sourceId }) => sourceId === source.id).length,
      createdAt: source.createdAt.toISOString(),
    };
  };
  const detailOf = async (call: TenantCall, id: string): Promise<SecretSourceView> =>
    viewOf(
      call,
      await sourceOf(call, id),
      await listSecretBindings(call.trx, call.ctx, call.ctx),
      await countSessionsWithoutSource(call.trx, call.ctx),
    );

  /** The address is checked again when a request is made, by where its name leads then. */
  const requireAddress = (settings: SecretSourceConfig): void => {
    if (settings.kind !== 'vault' || config.YOKE_ALLOW_PRIVATE_SECRET_SOURCES) return;
    try {
      checkPublicUrl(new URL(settings.address));
    } catch (error) {
      if (!(error instanceof AddressNotAllowedError)) throw error;
      throw new ApiError('validation_failed', 'this installation does not allow the address of this Vault');
    }
  };
  const store = async (
    { trx, ctx }: TenantCall,
    name: string,
    credential: object | undefined,
  ): Promise<string | null> =>
    credential === undefined
      ? null
      : secrets.put(trx, ctx, { kind: 'secret_source', name, value: JSON.stringify(credential) });
  /** What the settings turned off can neither be set up nor asked. */
  const requireKind = async (
    { trx, ctx }: TenantCall,
    source: Parameters<typeof unavailable>[0],
    projectId: string | null,
  ) => {
    const settings = await loadSettings(trx, ctx, config, projectId === null ? {} : { projectId });
    const personal = settings['connections.allowPersonal'];
    if (source.ownerUserId !== null && !personal.value) {
      const message = 'personal connections are turned off here';
      throw refusedBy('not_allowed_by_policy', message, 'connections.allowPersonal', personal);
    }
    const problem = unavailable(source, settings);
    if (problem !== null) throw new ApiError('conflict', `the connection cannot be used: ${problem.reason}`);
    return settings;
  };

  /** Of a private network: one of its keys, to greet the server with. A free one, if there is any. */
  const checkNetwork = async (
    source: SecretSourceRecord,
    credential: string | null,
    peer: { privateKey: string } | null,
  ): Promise<string | null> => {
    if (source.config.kind !== 'vpn_wireguard') return null;
    if (!peer) return 'machines use all of its addresses, so there is none to try it with';
    const { presharedKey } = credential === null ? {} : (JSON.parse(credential) as { presharedKey?: string });
    const { privateKey } = peer;
    try {
      const allowPrivate = config.YOKE_ALLOW_PRIVATE_SECRET_SOURCES;
      const now = () => deps.clock.now();
      await greetWireGuardServer(source.config, { privateKey, presharedKey }, { allowPrivate, now });
      return null;
    } catch (error) {
      if (error instanceof SourceError) return error.message;
      throw error;
    }
  };

  /** Tells AWS that a login has ended, once that is stored. Nobody waits for the answer. */
  const signOutLater = ({ reply }: TenantCall, signOut: SignOut | null): void => {
    if (signOut) reply.raw.once('finish', () => void signOut().catch(ignore));
  };

  /** Ends what the source gave out, once the change is stored. */
  const wakeLater = ({ reply }: TenantCall): void => {
    reply.raw.once('finish', () => {
      leases.wake();
    });
  };

  app.get(
    '/secret-sources',
    tenant(async (call): Promise<SecretSourceList> => {
      requireAnyManager(call);
      const bindings = await listSecretBindings(call.trx, call.ctx, call.ctx);
      const without = await countSessionsWithoutSource(call.trx, call.ctx);
      const items: SecretSourceView[] = [];
      for (const source of await listSecretSources(call.trx, call.ctx, call.ctx)) {
        if (!allows(call.ctx, managing(source))) continue;
        items.push(await viewOf(call, source, bindings, without));
      }
      return { items, nextCursor: null };
    }),
  );

  app.post(
    '/secret-sources',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      requireAnyManager(call);
      const input = parse(CreateSecretSource, call.request.body);
      const projectId = input.projectId ?? null;
      const personal = input.scope === 'personal';
      const ownerUserId = personal ? ctx.userId : null;
      requirePermission(call, managing({ ownerUserId }));
      await requireProject(call, projectId);
      requireAddress(input.config);
      await requireKind(call, { config: input.config, disabledAt: null, ownerUserId }, projectId);
      await lockSecretSources(trx, ctx);
      const created = await createSecretSource(trx, ctx, {
        personal,
        projectId,
        name: input.name,
        config: input.config,
        required: input.required,
        credentialSecretId: await store(call, input.name, input.credential),
        now,
      });
      if (!created.ok) throw nameTaken();
      const added = { id: created.value, name: input.name, config: input.config };
      await setNetworkPeers(trx, ctx, secrets, added, now);
      await audit(call, 'create', created.value, { kind: input.config.kind, scope: input.scope, projectId });
      call.reply.code(201);
      return detailOf(call, created.value);
    }),
  );

  app.get(
    '/secret-sources/:sourceId',
    tenant(async (call) => detailOf(call, (await managedSource(call)).id)),
  );

  app.patch(
    '/secret-sources/:sourceId',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      requireAnyManager(call);
      const { name, status, required } = parse(UpdateSecretSource, call.request.body);
      await lockSecretSources(trx, ctx);
      const source = await managedSource(call);
      const disabledAt =
        status === undefined ? undefined : status === 'active' ? null : (source.disabledAt ?? now);
      const updated = await updateSecretSource(trx, ctx, source, { name, disabledAt, required });
      if (!updated.ok) throw nameTaken();
      const { id } = source;
      if (name !== undefined && name !== source.name) await audit(call, 'rename', id, {});
      if (disabledAt !== undefined && (disabledAt === null) !== (source.disabledAt === null)) {
        await audit(call, disabledAt === null ? 'enable' : 'disable', id, {});
      }
      if (required !== undefined && required !== source.required)
        await audit(call, 'require', id, { required });
      if (disabledAt) wakeLater(call);
      if (disabledAt !== undefined) await updateMachinesOf(trx, ctx, id, now);
      return detailOf(call, id);
    }),
  );

  // Turns that start from now on use it. One that runs keeps what it has.
  app.put(
    '/secret-sources/:sourceId/configuration',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      await managedSource(call);
      const input = parse(PutSecretSourceConfiguration, call.request.body);
      requireAddress(input.config);
      await lockSecretSources(trx, ctx);
      const source = await managedSource(call);
      if (input.config.kind !== source.config.kind) {
        throw new ApiError('conflict', 'a source cannot become one of another kind; add another one');
      }
      if (!(await loginStays(call, source, input.config))) {
        signOutLater(call, await awsSignIns.forget(trx, ctx, source.id));
      }
      const credentialSecretId = await store(call, source.name, input.credential);
      await replaceSecretSourceConfig(trx, ctx, { id: source.id, config: input.config, credentialSecretId });
      if (source.credentialSecretId !== null) await secrets.revoke(trx, ctx, source.credentialSecretId);
      await clearSecretSourceFailures(trx, ctx, [source.id]);
      await setNetworkPeers(trx, ctx, secrets, { ...source, config: input.config }, now);
      await updateMachinesOf(trx, ctx, source.id, now);
      await audit(call, 'configure', source.id, { version: source.version + 1 });
      return detailOf(call, source.id);
    }),
  );

  // No transaction stays open while the source answers, so this runs one before and one after.
  app.post('/secret-sources/:sourceId/validate', async (request, reply) => {
    const { source, credential, use, peer, maxSeconds } = await runInTenant(
      deps,
      request,
      reply,
      async (call) => {
        const chosen = await managedSource(call);
        const settings = await requireKind(call, { ...chosen, disabledAt: null }, chosen.projectId);
        const maxSeconds = settings['connections.maxCredentialSeconds'].value;
        const { userId, organizationId } = call.ctx;
        // There is no session, so the other side is shown the source in its place.
        const { id: sourceId } = chosen;
        const none = {
          organizationId,
          sourceId,
          projectId: chosen.projectId ?? sourceId,
          sessionId: sourceId,
          userId,
        };
        const context = { secretSourceId: chosen.id };
        const purpose = 'secret_source.validate';
        const free = (await listNetworkPeers(call.trx, call.ctx, sourceId)).find(({ inUse }) => !inUse);
        try {
          const found = {
            source: chosen,
            use: none,
            maxSeconds,
            // One that a machine uses would lose its connection to this.
            peer: free
              ? {
                  privateKey: await secrets.resolve(call.trx, call.ctx, free.privateSecretId, {
                    purpose,
                    userId,
                    context,
                  }),
                }
              : null,
          };
          if (chosen.credentialSecretId === null) return { ...found, credential: null };
          const value = await secrets.resolve(call.trx, call.ctx, chosen.credentialSecretId, {
            purpose,
            userId,
            context,
          });
          return { ...found, credential: value };
        } catch (error) {
          if (!(error instanceof SecretUnavailableError)) throw error;
          return { source: chosen, credential: undefined, use: none, peer: null, maxSeconds };
        }
      },
    );
    const problem =
      credential === undefined
        ? 'its stored credential cannot be read'
        : source.config.kind === 'vpn_wireguard'
          ? await checkNetwork(source, credential, peer)
          : await reader.check(source, credential, use, maxSeconds);
    return runInTenant(deps, request, reply, async (call) => {
      requirePermission(call, managing(source));
      const { trx, ctx, now } = call;
      const { id, version } = source;
      await recordSecretSourceCheck(trx, ctx, { id, version, problem, now });
      if (problem === null) await clearSecretSourceFailures(trx, ctx, [id]);
      await audit(call, 'validate', id, { version }, problem !== null);
      return detailOf(call, id);
    });
  });

  app.delete(
    '/secret-sources/:sourceId',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      requireAnyManager(call);
      await lockSecretSources(trx, ctx);
      const source = await managedSource(call);
      await updateMachinesOf(trx, ctx, source.id, now);
      await setNetworkPeers(trx, ctx, secrets, { ...source, config: null }, now);
      signOutLater(call, await awsSignIns.forget(trx, ctx, source.id));
      await removeSecretSource(trx, ctx, { id: source.id, now });
      if (source.credentialSecretId !== null) await secrets.revoke(trx, ctx, source.credentialSecretId);
      await audit(call, 'remove', source.id, {});
      wakeLater(call);
      call.reply.code(204);
    }),
  );

  // ---------------------------------------------------------------- AWS IAM Identity Center

  /** `sourceOf` for one that somebody signs in to. */
  const portalSource = async (call: TenantCall) => {
    const source = await managedSource(call);
    if (source.config.kind !== 'aws_sso')
      throw new ApiError('conflict', 'nobody signs in to this connection');
    return { source, settings: source.config };
  };
  /** Of AWS, with its reason. */
  const askAws = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (error) {
      if (error instanceof SourceError) throw new ApiError('conflict', error.message);
      throw error;
    }
  };

  // Gives the caller a code to confirm at AWS. Sessions get the rights of whoever confirms it.
  app.post('/secret-sources/:sourceId/aws-sign-in', async (request, reply) => {
    const settings = await runInTenant(deps, request, reply, async (call) => {
      const found = await portalSource(call);
      await requireKind(call, { ...found.source, disabledAt: null }, found.source.projectId);
      return found.settings;
    });
    const code = await askAws(awsSignIns.begin(settings));
    return runInTenant(deps, request, reply, async (call) => {
      await lockSecretSources(call.trx, call.ctx);
      const found = await portalSource(call);
      if (portalOf(found.settings) !== portalOf(settings)) {
        throw new ApiError('conflict', 'the connection was changed meanwhile; sign in again');
      }
      signOutLater(call, await awsSignIns.store(call.trx, call.ctx, found.source, code));
      call.reply.code(201);
      return detailOf(call, found.source.id);
    });
  });

  // Whether the caller has confirmed it. Can be asked at any time: AWS is asked only as often as it allows.
  app.post('/secret-sources/:sourceId/aws-sign-in/check', async (request, reply) => {
    const { ctx, sourceId } = await runInTenant(deps, request, reply, async (call) => ({
      ctx: call.ctx,
      sourceId: (await portalSource(call)).source.id,
    }));
    const status = await awsSignIns.poll(ctx, sourceId);
    return runInTenant(deps, request, reply, async (call) => {
      const { source } = await portalSource(call);
      if (status !== 'pending') await audit(call, 'sign_in', source.id, {}, status === 'ended');
      return detailOf(call, source.id);
    });
  });

  app.delete(
    '/secret-sources/:sourceId/aws-sign-in',
    tenant(async (call) => {
      requireAnyManager(call);
      await lockSecretSources(call.trx, call.ctx);
      const { source } = await portalSource(call);
      const [signIn] = await listAwsSignIns(call.trx, call.ctx, { sourceId: source.id });
      signOutLater(call, await awsSignIns.forget(call.trx, call.ctx, source.id));
      if (signIn) await audit(call, 'sign_out', source.id, {});
      return detailOf(call, source.id);
    }),
  );

  // What whoever signed in can use, to choose from.
  app.get('/secret-sources/:sourceId/aws-accounts', async (request, reply): Promise<AwsAccountList> => {
    const { ctx, id } = await runInTenant(deps, request, reply, async (call) => ({
      ctx: call.ctx,
      id: (await portalSource(call)).source.id,
    }));
    return { items: await askAws(awsSignIns.accounts(ctx, id)), nextCursor: null };
  });
  app.get(
    '/secret-sources/:sourceId/aws-accounts/:accountId/roles',
    async (request, reply): Promise<AwsRoleList> => {
      const { ctx, id } = await runInTenant(deps, request, reply, async (call) => ({
        ctx: call.ctx,
        id: (await portalSource(call)).source.id,
      }));
      const { accountId } = parse(AccountParams, request.params);
      return { items: await askAws(awsSignIns.roles(ctx, id, accountId)), nextCursor: null };
    },
  );

  // What has to be entered at the server of a private network. Public keys only.
  app.get(
    '/secret-sources/:sourceId/peers',
    tenant(async (call): Promise<NetworkPeerList> => {
      const { id } = await managedSource(call);
      const peers = await listNetworkPeers(call.trx, call.ctx, id);
      return {
        items: peers.map(({ address, publicKey, inUse }) => ({ address, publicKey, inUse })),
        nextCursor: null,
      };
    }),
  );

  app.get(
    '/secret-bindings',
    tenant(async (call): Promise<SecretBindingList> => {
      requirePermission(call, 'secret_source.use');
      const { projectId } = parse(SecretBindingQuery, call.request.query);
      const bindings = await listSecretBindings(call.trx, call.ctx, {
        userId: call.ctx.userId,
        ...(projectId !== undefined && { projectId }),
      });
      return { items: await bindingViews(call.trx, call.ctx, bindings, call.now), nextCursor: null };
    }),
  );

  app.post(
    '/secret-bindings',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      requireAnyManager(call);
      const { sourceId, mode, delivery, ...input } = parse(CreateSecretBinding, call.request.body);
      await lockSecretSources(trx, ctx);
      const source = await managedSource(call, sourceId);
      const projectId = input.projectId ?? source.projectId;
      await requireProject(call, projectId);
      if (source.projectId !== null && projectId !== source.projectId) {
        throw new ApiError('validation_failed', 'the source belongs to another project');
      }
      requireFields(source.config, delivery);
      const others = await listSecretBindings(trx, ctx, ctx);
      const { ownerUserId } = source;
      const candidate = { id: '', sourceId, ownerUserId, projectId, mode, delivery };
      // Optional ones may overlap: whoever chooses for a session cannot choose both.
      for (const other of mode === 'always' ? others : []) {
        const both = bindingConflict(other, candidate);
        if (both === null) continue;
        throw new ApiError('conflict', `the connection "${other.source.name}" already sets ${both} here`);
      }
      const id = await createSecretBinding(trx, ctx, { sourceId, projectId, mode, delivery, now });
      const variables = Object.keys(deliveredVariables(delivery));
      const detail = { bindingId: id, projectId, mode, delivery: delivery.type, variables };
      await audit(call, 'bind', sourceId, detail);
      call.reply.code(201);
      const created = (await listSecretBindings(trx, ctx, ctx)).filter((binding) => binding.id === id);
      const [view] = await bindingViews(trx, ctx, created, now);
      if (!view) throw new Error(`binding ${id} was not stored`);
      return view;
    }),
  );

  app.delete(
    '/secret-bindings/:bindingId',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      requireAnyManager(call);
      const { bindingId } = parse(BindingParams, call.request.params);
      await lockSecretSources(trx, ctx);
      const binding = (await listSecretBindings(trx, ctx, ctx)).find(({ id }) => id === bindingId);
      if (binding) requirePermission(call, managing(binding));
      if (!binding || !(await removeSecretBinding(trx, ctx, { id: bindingId, now }))) {
        throw notFound('secret binding');
      }
      await updateMachinesOf(trx, ctx, binding.sourceId, now);
      await audit(call, 'unbind', binding.sourceId, { bindingId });
      call.reply.code(204);
    }),
  );

  app.get(
    '/sessions/:sessionId/secret-bindings',
    tenant(async (call) =>
      sessionBindings(
        call.trx,
        call.ctx,
        config,
        await readableSession(call, sessionIdOf(call.request)),
        call.now,
      ),
    ),
  );

  // Counts on the same machine: at once where it has the values everywhere, else from the next turn on.
  app.put(
    '/sessions/:sessionId/secret-bindings',
    tenant(async (call) => {
      const session = await writableSession(call, sessionIdOf(call.request), 'secret_source.use');
      await chooseSecretBindings(call, session, parse(PutSessionSecretBindings, call.request.body));
      await updateSessionNetworks(call.trx, call.ctx, session, call.now);
      return sessionBindings(call.trx, call.ctx, config, session, call.now);
    }),
  );

  app.get(
    '/sessions/:sessionId/networks',
    tenant(async (call) =>
      sessionNetworks(call.trx, call.ctx, await readableSession(call, sessionIdOf(call.request))),
    ),
  );

  // Has the machine join again what it should be in.
  app.post(
    '/sessions/:sessionId/networks/join',
    tenant(async (call) => {
      const session = await writableSession(call, sessionIdOf(call.request), 'secret_source.use');
      await updateSessionNetworks(call.trx, call.ctx, session, call.now);
      call.reply.code(202);
      return sessionNetworks(call.trx, call.ctx, session);
    }),
  );
}

/** Whether a service outside can fetch the keys of the issuer. */
function isPublicHttps(url: string): boolean {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') return false;
  try {
    checkPublicUrl(parsed);
    return true;
  } catch (error) {
    if (error instanceof AddressNotAllowedError) return false;
    throw error;
  }
}

const sourceIdOf = (call: TenantCall): string => parse(SourceParams, call.request.params).sourceId;

async function sourceOf({ trx, ctx }: TenantCall, id: string): Promise<SecretSourceRecord> {
  const [source] = await listSecretSources(trx, ctx, { id, userId: ctx.userId });
  if (!source) throw notFound('secret source');
  return source;
}

/** Where people sign in for it. The same text for the same portal. */
const portalOf = (config: SecretSourceConfig): string | null =>
  config.kind === 'aws_sso' ? `${config.ssoRegion} ${config.startUrl}` : null;
const ignore = () => undefined;

const scopeOf = ({ ownerUserId }: Pick<SecretSourceRecord, 'ownerUserId'>): ConnectionScope =>
  ownerUserId === null ? 'organization' : 'personal';
/** What it takes to change a source. The personal ones of others are never found. */
const managing = ({ ownerUserId }: Pick<SecretSourceRecord, 'ownerUserId'>): Permission =>
  ownerUserId === null ? 'secret_source.manage' : 'secret_source.manage_own';
/** Asked before a source is looked for, so that nobody else learns which ones there are. */
function requireAnyManager(call: TenantCall): void {
  if (!allows(call.ctx, 'secret_source.manage')) requirePermission(call, 'secret_source.manage_own');
}
async function managedSource(call: TenantCall, id = sourceIdOf(call)): Promise<SecretSourceRecord> {
  requireAnyManager(call);
  const source = await sourceOf(call, id);
  requirePermission(call, managing(source));
  return source;
}

/**
 * A login belongs to the portal where it was made. What it is used for is chosen by whoever signed in:
 * nobody else can point it at another account of theirs.
 */
async function loginStays(
  { trx, ctx }: TenantCall,
  { id, config: before }: SecretSourceRecord,
  after: SecretSourceConfig,
): Promise<boolean> {
  if (before.kind !== 'aws_sso' || after.kind !== 'aws_sso') return true;
  if (portalOf(before) !== portalOf(after)) return false;
  if (before.accountId === after.accountId && before.roleName === after.roleName) return true;
  const [signIn] = await listAwsSignIns(trx, ctx, { sourceId: id });
  return signIn?.userId === ctx.userId;
}

async function requireProject({ trx, ctx }: TenantCall, projectId: string | null): Promise<void> {
  if (projectId !== null && !(await getProject(trx, ctx, projectId))) throw notFound('project');
}

const nameTaken = () => new ApiError('conflict', 'a connection with this name already exists here');

/** What a Vault holds is known only when it is asked. */
function requireFields(config: SecretSourceConfig, delivery: SecretDelivery): void {
  const { kind } = config;
  if (delivery.type === 'aws_container') {
    if (kind === 'aws_role' || kind === 'aws_sso') return;
    throw new ApiError('validation_failed', 'only a connection to AWS gives keys to AWS SDKs');
  }
  if (delivery.type === 'private_network') {
    if (kind === 'vpn_wireguard') return;
    throw new ApiError('validation_failed', 'only a private network can be joined');
  }
  if (kind === 'vpn_wireguard') {
    throw new ApiError('validation_failed', 'machines join a private network; it has no values');
  }
  if (delivery.type === 'vault_token') {
    if (kind === 'vault') return;
    throw new ApiError('validation_failed', 'only a Vault gives a token of Vault');
  }
  if (kind === 'vault') {
    if (config.engine !== 'none') return;
    throw new ApiError('validation_failed', 'the source reads nothing; it gives a token of Vault only');
  }
  const fields: readonly string[] = kind === 'static' ? ['value'] : AWS_FIELDS;
  const unknown = Object.values(delivery.variables).find((field) => !fields.includes(field));
  if (unknown === undefined) return;
  throw new ApiError('validation_failed', `the source has no such field; it has ${fields.join(', ')}`);
}

const audit = (call: TenantCall, action: string, sourceId: string, detail: object, failed = false) =>
  appendUserAction(
    call.trx,
    {
      ...call.ctx,
      action: `secret_source.${action}`,
      target: { type: 'secret_source', id: sourceId },
      outcome: failed ? 'failed' : 'ok',
      detail: { ...detail },
    },
    call.now,
  );
