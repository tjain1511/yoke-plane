import {
  type ConnectorDetail,
  type ConnectorList,
  type ConnectorOAuthView,
  type ConnectorPlugin,
  type ConnectorToolView,
  type ConnectorView,
  CreateConnector,
  hasPlaceholder,
  Id,
  type PermissionMode,
  PutConnectorCredential,
  PutConnectorToolRule,
  PutSessionConnectors,
  type SessionConnectorView,
  type ToolEffect,
  UpdateConnector,
} from '@yoke/contracts';
import {
  addConnectorCredential,
  type Connector,
  type ConnectorCredential,
  createConnector,
  createConnectorRefresh,
  credentialHolder,
  getConnector,
  getConnectorCredential,
  getConnectorOAuth,
  getConnectorToolRules,
  listConnectors,
  listSessionConnectors,
  lockConnector,
  lockPlugin,
  putConnectorToolRule,
  recordConnectorProblem,
  revokeConnectorCredential,
  type StoredTool,
  updateConnector,
} from '@yoke/db';
import {
  allows,
  canSeePlugin,
  decideInMode,
  decideTool,
  deniesEverything,
  exposedToolName,
  isWithin,
  pluginServersAllowed,
  type ResolvedSettings,
  SETTINGS,
} from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import {
  grantConnectors,
  lacksCredential,
  personalConnectorRefused,
  removeConnectors,
  requiredByPlugins,
} from '../connectors.ts';
import { endGrants, type EndingGrant, takeGrants } from '../connector-oauth.ts';
import { credentialView } from '../credential-view.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { harnessViews, isForHarness, offeredHarnesses } from '../harness-connectors.ts';
import { refreshHarnessTools, requireOffered } from '../harness-sign-in-store.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { idempotent } from '../http/idempotency.ts';
import {
  readableSession,
  requirePermission,
  runInTenant,
  sessionIdOf,
  stayMember,
  type TenantCall,
  type TenantRoutes,
  writableSession,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { pluginRefused } from '../plugins.ts';
import { loadSettings, refusedBy, rejected } from '../settings.ts';

const ConnectorParams = z.object({ connectorId: Id });
/** The gateway connects and lists within its own limits, which are shorter by default. */
const REFRESH_TIMEOUT_MS = 60_000;

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'secrets'>;

/**
 * The connector catalogue: MCP servers, who may use them, with which credential and under which
 * policy. The gateway enforces all of it when an agent calls. Routes that take a credential take no
 * `Idempotency-Key`: its record would hold a hash of the credential.
 */
export function registerConnectorRoutes(app: FastifyInstance, tenant: TenantRoutes, deps: Deps): void {
  const { config, secrets } = deps;

  app.get(
    '/connectors',
    tenant(async (call) => {
      requirePermission(call, 'connector.use');
      const items: ConnectorView[] = [];
      for (const connector of await listConnectors(call.trx, call.ctx))
        items.push(await viewOf(call, connector));
      return {
        items,
        nextCursor: null,
        offeredHarnesses: offeredHarnesses(config, await loadSettings(call.trx, call.ctx, config)),
        offeredTransports: config.YOKE_ALLOW_STDIO_CONNECTORS ? ['http', 'stdio'] : ['http'],
      } satisfies ConnectorList;
    }),
  );

  app.get(
    '/connectors/:connectorId',
    tenant(async (call) => detailOf(call, (await usableConnector(call)).id)),
  );

  app.post('/connectors', async (request, reply) => {
    const made = await runInTenant(deps, request, reply, async (call) => {
      const { trx, ctx, now } = call;
      requirePermission(call, 'connector.use');
      const input = parse(CreateConnector, call.request.body);
      await stayMember(call);
      const own = input.scope === 'personal';
      requirePermission(call, own ? 'connector.manage_own' : 'connector.manage_shared');
      if (input.auth === 'oauth' && input.transport === 'stdio') {
        throw new ApiError('not_implemented', 'signing in with OAuth needs a connector with an address');
      }
      if (input.transport === 'stdio' && !config.YOKE_ALLOW_STDIO_CONNECTORS) {
        throw new ApiError(
          'connector_not_allowed',
          'connectors that run a command are turned off in this installation',
        );
      }
      const insecure = input.transport === 'http' && new URL(input.url).protocol !== 'https:';
      if (insecure && !config.YOKE_ALLOW_PRIVATE_CONNECTORS) {
        throw new ApiError('connector_not_allowed', 'the address of a connector has to start with https://');
      }
      call.reply.code(201);
      let ending: EndingGrant[] = [];
      const view = await idempotent(call, input, async () => {
        const settings = await loadSettings(trx, ctx, config);
        const http = input.transport === 'http' ? input : undefined;
        const stdio = input.transport === 'stdio' ? input : undefined;
        const { name, displayName, scope, transport, auth, credentialMode } = input;
        if (scope === 'personal' && !settings['connector.allowPersonal'].value) {
          throw personalConnectorRefused(settings['connector.allowPersonal']);
        }
        const policy = input.policy ?? {
          defaultEffect: settings['connector.defaultEffect'].value,
          allowReadOnly: false,
          locked: false,
        };
        requireEffect(settings, policy.defaultEffect);
        if (http?.harnesses) requireOffered(config, settings, http.harnesses);
        const place = http?.plugin && (await pluginOfConnector(call, config, http, http.plugin));
        const plugin = place?.plugin;
        if (plugin && deniesEverything(policy)) throw deniedForPlugin(plugin);
        if (place?.replaced) ending = await removeConnectors(deps, call, [place.replaced]);
        const created = await createConnector(trx, ctx, {
          ownerUserId: scope === 'personal' ? ctx.userId : null,
          name,
          displayName,
          transport,
          url: http?.url ?? null,
          command: stdio?.command ?? null,
          args: stdio?.args ?? [],
          environment: stdio?.environment ?? {},
          auth,
          headerName: http?.headerName ?? null,
          credentialVariable: stdio?.credentialVariable ?? null,
          credentialMode,
          harnesses: http?.harnesses,
          policy,
          plugin,
          now,
        });
        if (!created.ok) throw new ApiError('conflict', 'a connector with this name already exists');
        const detail = {
          ...{ name, scope, transport, auth, credentialMode, policy },
          ...(http?.harnesses && { harnesses: http.harnesses }),
          ...(plugin && { plugin: plugin.id, server: plugin.server }),
        };
        await audit(call, 'create', created.value.id, detail);
        return detailOf(call, created.value.id);
      });
      return { ctx, ending, view };
    });
    await endGrants(deps, made.ctx, made.ending, request.log);
    return made.view;
  });

  app.patch(
    '/connectors/:connectorId',
    tenant(async (call) => {
      const connector = await manageableConnector(call);
      const { status, displayName, ...patch } = parse(UpdateConnector, call.request.body);
      // A plugin does not work without it. Whoever wants it gone turns off the plugin, which ends calls at once.
      const isStopped = status === 'disabled' || (patch.policy && deniesEverything(patch.policy));
      if (connector.plugin && isStopped) throw requiredByPlugins(connector, [connector.plugin]);
      if (patch.credentialMode === 'shared' && connector.ownerUserId !== null) {
        throw new ApiError('validation_failed', 'only connectors of the organization can share a credential');
      }
      if (patch.policy && patch.policy.defaultEffect !== connector.policy.defaultEffect) {
        requireEffect(await loadSettings(call.trx, call.ctx, config), patch.policy.defaultEffect);
      }
      const disabledAt =
        status === undefined ? undefined : status === 'active' ? null : (connector.disabledAt ?? call.now);
      await updateConnector(call.trx, call.ctx, connector.id, { ...patch, displayName, disabledAt });
      if (displayName !== undefined && displayName !== connector.displayName) {
        await audit(call, 'rename', connector.id, { from: connector.displayName, to: displayName });
      }
      const changes = { ...patch, ...(status && { status }) };
      if (Object.keys(changes).length > 0) await audit(call, 'update', connector.id, changes);
      return detailOf(call, connector.id);
    }),
  );

  // Takes it away from every session and deletes everybody's credentials for it.
  app.delete('/connectors/:connectorId', async (request, reply) => {
    const removed = await runInTenant(deps, request, reply, async (call) => {
      const connector = await manageableConnector(call);
      if (connector.plugin) throw requiredByPlugins(connector, [connector.plugin]);
      return { ctx: call.ctx, ending: await removeConnectors(deps, call, [connector]) };
    });
    await endGrants(deps, removed.ctx, removed.ending, request.log);
    return reply.code(204).send();
  });

  app.put(
    '/connectors/:connectorId/credential',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      await stayMember(call);
      const { connector, holder } = await credentialTarget(call);
      const { credential } = parse(PutConnectorCredential, call.request.body);
      if (connector.auth === 'none') {
        throw new ApiError('validation_failed', 'this connector takes no credential');
      }
      if (connector.auth === 'oauth') {
        throw new ApiError('validation_failed', 'sign in to this connector instead of adding a credential');
      }
      const stored = await getConnectorCredential(trx, ctx, { connectorId: connector.id, holder });
      if (stored) {
        await secrets.rotate(trx, ctx, stored.secretId, credential);
      } else {
        const secretId = await secrets.put(trx, ctx, {
          kind: 'connector.credential',
          name: connector.name,
          value: credential,
          ...(holder !== null && { ownerUserId: holder }),
        });
        await addConnectorCredential(trx, ctx, { connectorId: connector.id, holder, secretId, now });
      }
      await audit(call, stored ? 'rotate_credential' : 'add_credential', connector.id, {
        shared: holder === null,
      });
      return detailOf(call, connector.id);
    }),
  );

  // Deletes the value for good. The next call that would use it is refused. A sign-in also ends at the
  // connector's server, if that offers it.
  app.delete('/connectors/:connectorId/credential', async (request, reply) => {
    const { ctx, ending, detail } = await runInTenant(deps, request, reply, async (call) => {
      const { trx, now } = call;
      const { connector, holder } = await credentialTarget(call);
      const connectorId = connector.id;
      const stored = await getConnectorCredential(trx, call.ctx, { connectorId, holder });
      let signIn: EndingGrant[] = [];
      if (stored) {
        const { id: credentialId, secretId } = stored;
        if (connector.auth === 'oauth') {
          signIn = await takeGrants(deps, trx, call.ctx, [{ connectorId, secretId }]);
        }
        await revokeConnectorCredential(trx, call.ctx, { credentialId, now });
        await secrets.revoke(trx, call.ctx, secretId);
        await audit(call, 'revoke_credential', connectorId, { shared: holder === null });
      }
      return { ctx: call.ctx, ending: signIn, detail: await detailOf(call, connectorId) };
    });
    await endGrants(deps, ctx, ending, request.log);
    return detail;
  });

  app.put(
    '/connectors/:connectorId/tool-rules',
    tenant(async (call) => {
      const { level, ...rule } = parse(PutConnectorToolRule, call.request.body);
      const connector = level === 'connector' ? await manageableConnector(call) : await usableConnector(call);
      if (level === 'user') requirePermission(call, 'connector.manage_own');
      await saveToolRule(call, connector, { level, ...rule });
      return detailOf(call, connector.id);
    }),
  );

  // The gateway asks the server, because commands run there. No transaction stays open meanwhile.
  app.post('/connectors/:connectorId/refresh', async (request, reply) => {
    const started = await runInTenant(deps, request, reply, async (call) => {
      const connector = await usableConnector(call);
      if ((await viewOf(call, connector)).needsCredential) {
        const first =
          connector.auth === 'oauth' ? 'sign in to the connector' : 'add a credential for the connector';
        throw new ApiError('conflict', `${first} first`);
      }
      if (isForHarness(connector)) return { ctx: call.ctx, connector, token: undefined };
      const expiresAt = new Date(call.now.getTime() + REFRESH_TIMEOUT_MS);
      return {
        connector,
        token: await createConnectorRefresh(call.trx, call.ctx, { connectorId: connector.id, expiresAt }),
      };
    });
    const connectorId = started.connector.id;
    let answered = true;
    // The gateway never connects to one of a harness.
    if (started.token === undefined) await refreshHarnessTools(deps, started.ctx, started.connector);
    else {
      answered = await askGateway(config, started.token).catch((error: unknown) => {
        request.log.error({ err: error, connectorId }, 'the connector gateway did not answer');
        return false;
      });
    }
    return runInTenant(deps, request, reply, async (call) => {
      if (!answered) {
        const problem = 'the connector gateway cannot be reached';
        await recordConnectorProblem(call.trx, call.ctx, { connectorId, problem });
      }
      const detail = await detailOf(call, (await usableConnector(call)).id);
      const { problem, toolCount } = detail.discovery;
      await appendUserAction(
        call.trx,
        {
          ...call.ctx,
          action: 'connector.refresh',
          target: { type: 'connector', id: connectorId },
          outcome: problem === null ? 'ok' : 'failed',
          detail: { toolCount, problem },
        },
        call.now,
      );
      return detail;
    });
  });

  app.get(
    '/sessions/:sessionId/connectors',
    tenant(async (call) =>
      sessionConnectors(call, (await readableSession(call, sessionIdOf(call.request))).id),
    ),
  );

  // Calls feel a change at once. The agent sees new tools from its next turn on.
  app.put(
    '/sessions/:sessionId/connectors',
    tenant(async (call) => {
      const session = await writableSession(call, sessionIdOf(call.request), 'connector.use');
      const { connectorIds } = parse(PutSessionConnectors, call.request.body);
      await grantConnectors(call, config, session.id, connectorIds);
      return sessionConnectors(call, session.id);
    }),
  );
}

/** A locked setting decides for every connector, and a cap leaves only some effects to choose from. */
function requireEffect(settings: ResolvedSettings, effect: ToolEffect): void {
  const key = 'connector.defaultEffect';
  const { value, lockedBy, cap } = settings[key];
  if (lockedBy && effect !== value) {
    const message = `${key} is locked at ${lockedBy} scope to "${value}"`;
    throw rejected({ key, reason: 'locked', message, causedBy: lockedBy }, 'connector.policy');
  }
  if (isWithin(SETTINGS[key], effect, cap)) return;
  throw refusedBy('not_allowed_by_policy', `${key} does not allow "${effect}"`, key, settings[key], { cap });
}

/**
 * The plugin whose server a new connector is for, locked until the transaction ends. The address and the
 * scope are the plugin's: one of a project becomes one of the organization, which only its administrators
 * can add, and only sessions with the plugin have it. Also the connector that the new one replaces.
 */
async function pluginOfConnector(
  call: TenantCall,
  config: Deps['config'],
  { url, scope, name }: Pick<CreateConnector, 'scope' | 'name'> & { url: string },
  wanted: { id: string; server: string; replace?: boolean | undefined },
): Promise<{ plugin: ConnectorPlugin; replaced: Connector | undefined }> {
  const { trx, ctx } = call;
  requirePermission(call, 'plugin.use');
  const plugin = await lockPlugin(trx, ctx, wanted.id);
  if (!plugin || !canSeePlugin(ctx, plugin)) throw notFound('plugin');
  const settings = await loadSettings(trx, ctx, config, {
    userId: ctx.userId,
    ...(plugin.projectId !== null && { projectId: plugin.projectId }),
  });
  if (!pluginServersAllowed(settings, plugin)) {
    const key = !settings['plugin.enabled'].value
      ? 'plugin.enabled'
      : settings['plugin.allowServers'].value
        ? 'plugin.allowPersonal'
        : 'plugin.allowServers';
    throw pluginRefused(settings, key);
  }
  if ((plugin.ownerUserId === null) !== (scope === 'organization')) {
    throw new ApiError(
      'validation_failed',
      plugin.ownerUserId === null
        ? 'a connector of a shared plugin has to be one of the organization'
        : 'a connector of a personal plugin has to be personal',
    );
  }
  const server = plugin.contents.remoteServers.find((one) => one.name === wanted.server);
  if (!server) throw notFound('server of the plugin');
  if (hasPlaceholder(server)) {
    throw new ApiError(
      'connector_not_allowed',
      'the address has a value of the machine in it; add a connector of its own with the whole address',
    );
  }
  if (server.url !== url) {
    throw new ApiError('conflict', 'the plugin has this server at another address now; look at it again');
  }
  const usable = await listConnectors(trx, ctx);
  const there = usable.find((one) => one.plugin?.id === plugin.id && one.plugin.server === server.name);
  if (there && wanted.replace !== true) {
    throw new ApiError('conflict', 'this server of the plugin has a connector already', {
      details: { reason: 'server_has_connector' },
    });
  }
  // Both could be in one session, where only one of them would be called by the name.
  if (usable.some((one) => one.name === name && one !== there)) {
    throw new ApiError('conflict', 'a connector with this name already exists');
  }
  return { plugin: { id: plugin.id, name: plugin.name, server: server.name }, replaced: there };
}

const deniedForPlugin = ({ name }: ConnectorPlugin): ApiError =>
  new ApiError(
    'validation_failed',
    `the plugin "${name}" would not work with a connector that denies all tools; deny single tools instead`,
  );

/** True when the gateway did it, whatever the connector answered. */
async function askGateway(
  config: Pick<Deps['config'], 'YOKE_GATEWAY_URL' | 'YOKE_GATEWAY_INTERNAL_URL'>,
  token: string,
): Promise<boolean> {
  const base = (config.YOKE_GATEWAY_INTERNAL_URL ?? config.YOKE_GATEWAY_URL).replace(/\/$/, '');
  const response = await fetch(`${base}/internal/v1/connector-refreshes`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
  });
  await response.body?.cancel();
  return response.status === 204;
}

/** One the caller may use. Another user's personal connector looks like one that does not exist. */
export async function usableConnector(call: TenantCall, lock = false): Promise<Connector> {
  requirePermission(call, 'connector.use');
  const { connectorId } = parse(ConnectorParams, call.request.params);
  const connector = await (lock ? lockConnector : getConnector)(call.trx, call.ctx, connectorId);
  if (!connector || (connector.ownerUserId !== null && connector.ownerUserId !== call.ctx.userId)) {
    throw notFound('connector');
  }
  return connector;
}

const canManage = ({ ctx }: TenantCall, connector: Connector): boolean =>
  allows(ctx, connector.ownerUserId === ctx.userId ? 'connector.manage_own' : 'connector.manage_shared');

/** One the caller may change, locked until the transaction ends. */
export async function manageableConnector(call: TenantCall): Promise<Connector> {
  const connector = await usableConnector(call, true);
  const permission =
    connector.ownerUserId === call.ctx.userId ? 'connector.manage_own' : 'connector.manage_shared';
  requirePermission(call, permission, { type: 'connector', id: connector.id });
  return connector;
}

/** Whose credential the caller sets: the organization's when the connector shares one. */
export async function credentialTarget(
  call: TenantCall,
): Promise<{ connector: Connector; holder: string | null }> {
  const connector = await usableConnector(call, true);
  const holder = credentialHolder(connector, call.ctx.userId);
  const permission = holder === null ? 'connector.manage_shared' : 'connector.manage_own';
  requirePermission(call, permission, { type: 'connector', id: connector.id });
  return { connector, holder };
}

async function viewOf(call: TenantCall, connector: Connector): Promise<ConnectorView> {
  const { trx, ctx } = call;
  const holder = credentialHolder(connector, ctx.userId);
  const harnesses = await harnessViews(trx, ctx, connector, ctx.userId);
  const stored =
    connector.auth === 'none' || harnesses
      ? undefined
      : await getConnectorCredential(trx, ctx, { connectorId: connector.id, holder });
  return {
    id: connector.id,
    name: connector.name,
    displayName: connector.displayName,
    scope: connector.ownerUserId === null ? 'organization' : 'personal',
    status: connector.disabledAt ? 'disabled' : 'active',
    plugin: connector.plugin,
    transport: connector.transport,
    url: connector.url,
    command: connector.command,
    args: connector.args,
    environment: Object.keys(connector.environment),
    auth: connector.auth,
    headerName: connector.headerName,
    credentialVariable: connector.credentialVariable,
    credentialMode: connector.credentialMode,
    policy: connector.policy,
    credential: stored ? credentialView(stored.credential) : null,
    needsCredential:
      connector.auth !== 'none' &&
      (harnesses
        ? harnesses.every(({ status }) => status !== 'signed_in')
        : !stored || stored.signInRequired),
    harnesses,
    ...(connector.auth === 'oauth' && { oauth: await oauthView(call, connector.id, stored) }),
    manageable: canManage(call, connector),
    discovery: {
      toolCount: connector.tools?.length ?? 0,
      hash: connector.toolsHash,
      refreshedAt: connector.toolsRefreshedAt?.toISOString() ?? null,
      changedAt: connector.toolsChangedAt?.toISOString() ?? null,
      changes: connector.toolsChanges,
      problem: connector.refreshProblem,
    },
    createdAt: connector.createdAt.toISOString(),
  };
}

async function oauthView(
  { trx, ctx }: TenantCall,
  connectorId: string,
  signIn: ConnectorCredential | undefined,
): Promise<ConnectorOAuthView> {
  const oauth = await getConnectorOAuth(trx, ctx, connectorId);
  const issuer = oauth?.server?.['issuer'];
  return {
    status: !signIn ? 'signed_out' : signIn.signInRequired ? 'sign_in_again' : 'signed_in',
    issuer: text(issuer),
    scopes: oauth?.scopes ?? [],
    client: oauth?.client
      ? {
          clientId: oauth.client.clientId,
          source: oauth.client.source,
          hasSecret: oauth.client.secretId !== null,
          callbackPort: oauth.client.callbackPort,
        }
      : null,
  };
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null ? { ...value } : null;

export async function detailOf(call: TenantCall, connectorId: string): Promise<ConnectorDetail> {
  const { trx, ctx } = call;
  const connector = await getConnector(trx, ctx, connectorId);
  if (!connector) throw notFound('connector');
  const rules = await getConnectorToolRules(trx, ctx, { connectorId, userId: ctx.userId });
  const toolView = ({ name, definition }: StoredTool): ConnectorToolView => {
    const annotations = record(definition['annotations']);
    const connectorRule = rules.connector.get(name);
    const userRule = rules.user.get(name);
    const readOnly = annotations?.['readOnlyHint'] === true;
    const decision = decideTool({ policy: connector.policy, readOnly, connectorRule, userRule });
    const inMode = (mode: PermissionMode) =>
      decideInMode(decision, { mode, readOnly, allowedForSession: false }).effect;
    return {
      name,
      exposedName: exposedToolName(connector.name, name),
      title: text(definition['title']),
      description: text(definition['description']),
      inputSchema: record(definition['inputSchema']) ?? {},
      annotations,
      ...decision,
      modes: { plan: inMode('plan'), ask: inMode('ask'), auto: inMode('auto') },
      rules: { connector: connectorRule ?? null, user: userRule ?? null },
    };
  };
  return { ...(await viewOf(call, connector)), tools: (connector.tools ?? []).map(toolView) };
}

/** Check first that the caller may set the rule at this level. */
export async function saveToolRule(
  call: TenantCall,
  connector: Connector,
  { level, ...rule }: PutConnectorToolRule,
): Promise<void> {
  const { trx, ctx, now } = call;
  const connectorId = connector.id;
  const save = (userId: string | null, effect: ToolEffect | null) =>
    putConnectorToolRule(trx, ctx, { connectorId, userId, ...rule, effect, now });
  if (connector.ownerUserId === null) await save(level === 'user' ? ctx.userId : null, rule.effect);
  else {
    // One person, so one rule, the one on the page of the connector. A second one could hide behind it.
    await save(ctx.userId, null);
    await save(null, rule.effect);
  }
  await audit(call, 'set_tool_rule', connectorId, { level, ...rule });
}

/** As the owner's calls would find them, whoever looks. */
async function sessionConnectors(call: TenantCall, sessionId: string) {
  const { trx, ctx } = call;
  const { ownerUserId: userId, harness } = await readableSession(call, sessionId);
  const items: SessionConnectorView[] = [];
  for (const connector of await listSessionConnectors(trx, ctx, sessionId)) {
    const needsCredential = await lacksCredential(trx, ctx, connector, { userId, harness });
    items.push({
      id: connector.id,
      name: connector.name,
      displayName: connector.displayName,
      scope: connector.ownerUserId === null ? 'organization' : 'personal',
      status: connector.disabledAt ? 'disabled' : 'active',
      plugin: connector.plugin,
      requiredBy: connector.requiredBy,
      harnesses: connector.harnesses,
      needsCredential,
      grantedAt: connector.grantedAt.toISOString(),
    });
  }
  return { items, nextCursor: null };
}

export const audit = (
  call: TenantCall,
  action: string,
  connectorId: string,
  detail: Record<string, unknown>,
) =>
  appendUserAction(
    call.trx,
    { ...call.ctx, action: `connector.${action}`, target: { type: 'connector', id: connectorId }, detail },
    call.now,
  );
