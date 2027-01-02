import {
  type ConnectorAddressKind,
  CreateConnector,
  GITHUB_TOKEN_VARIABLES,
  type HarnessKind,
  MAX_PLUGIN_ADDRESSES,
  type PluginRemoteServer,
  type PluginServerState,
  type PluginServerView,
} from '@yoke/contracts';
import {
  type Connector,
  createConnector,
  getConnector,
  getSessionServers,
  type GrantedPlugin,
  listConnectors,
  listServerCandidates,
  listSessionSecretBindings,
  type Plugin,
  type TenantScope,
  type Trx,
} from '@yoke/db';
import {
  allows,
  authForServer,
  connectorsForPlugins,
  deniesEverything,
  effectiveSecrets,
  missingVariables,
  pluginAllowed,
  pluginFits,
  pluginServersDenied,
  type ResolvedSettings,
  type ServerNeed,
} from '@yoke/domain';
import { AWS_FIELDS } from '@yoke/secrets/sources';
import { appendUserAction } from './audit.ts';
import { addressKindOf } from './connector-address.ts';
import { freeName, lacksCredential, personalConnectorRefused } from './connectors.ts';
import type { ApiDependencies } from './dependencies.ts';
import { planGithubToken } from './github-token.ts';
import { ApiError } from './http/errors.ts';
import { type Action, requirePermission } from './http/tenant.ts';
import { loadSettings, refusedBy, type SettingsConfig } from './settings.ts';

type Config = SettingsConfig & Pick<ApiDependencies['config'], 'YOKE_ALLOW_PRIVATE_CONNECTORS'>;
/** What an address said about signing in, by address. */
export type AddressKinds = ReadonlyMap<string, ConnectorAddressKind>;

/** The servers of a plugin that cannot work here, as one sentence for all of them. */
export const serversRefused = (settings: ResolvedSettings): ApiError =>
  refusedBy(
    'not_allowed_by_policy',
    'the plugin needs its MCP servers, and those of plugins are turned off here',
    'plugin.allowServers',
    settings['plugin.allowServers'],
  );

// ------------------------------------------------------------------ Bringing connectors

/**
 * The servers of a plugin that nothing is there for yet. Refuses a plugin that could not work: where its
 * servers are turned off, and where the caller may not add what it needs.
 */
export async function serversToBring(
  call: Action,
  config: Config,
  settings: ResolvedSettings,
  plugin: Pick<Plugin, 'id' | 'name' | 'ownerUserId' | 'projectId' | 'contents'>,
): Promise<PluginRemoteServer[]> {
  const { trx, ctx } = call;
  if (pluginServersDenied(settings, plugin.contents)) throw serversRefused(settings);
  if (plugin.contents.remoteServers.length > MAX_PLUGIN_ADDRESSES) {
    const most = String(MAX_PLUGIN_ADDRESSES);
    throw new ApiError('validation_failed', `a plugin can have at most ${most} servers with an address`);
  }
  const allowPersonal = settings['connector.allowPersonal'];
  const wanted = connectorsForPlugins([plugin], await listServerCandidates(trx, ctx, ctx.userId), {
    ...{ chosen: [], harness: null, allowPersonal: allowPersonal.value },
  }).flatMap(({ problem, server }) => (problem === 'missing' ? [server] : []));
  if (wanted.length === 0) return [];
  const personal = plugin.ownerUserId !== null;
  requirePermission(call, 'connector.use');
  requirePermission(call, personal ? 'connector.manage_own' : 'connector.manage_shared');
  if (personal && !allowPersonal.value) throw personalConnectorRefused(allowPersonal);
  const insecure = wanted.find(({ url }) => !config.YOKE_ALLOW_PRIVATE_CONNECTORS && !isHttps(url));
  if (insecure) {
    throw new ApiError(
      'connector_not_allowed',
      `the plugin needs the MCP server "${insecure.name}", whose address does not start with https://`,
    );
  }
  const effect = settings['connector.defaultEffect'];
  if (deniesEverything({ defaultEffect: effect.value, allowReadOnly: false })) {
    throw refusedBy(
      'not_allowed_by_policy',
      `the plugin needs the MCP server "${wanted[0]?.name ?? ''}", and new connectors deny all tools here; add a connector for its address with rules of its own first`,
      'connector.defaultEffect',
      effect,
    );
  }
  return wanted;
}

const isHttps = (url: string) => URL.canParse(url) && new URL(url).protocol === 'https:';

/** Asks all of them at once what they want. Open no transaction meanwhile. */
export async function askAddresses(
  config: Config,
  servers: readonly PluginRemoteServer[],
): Promise<AddressKinds> {
  const asked = servers.map(async ({ url, headers = [] }) => {
    // The headers that the plugin sends say it already.
    const kind =
      headers.length > 0 ? 'unknown' : await addressKindOf(url, config.YOKE_ALLOW_PRIVATE_CONNECTORS);
    return [url, kind] as const;
  });
  return new Map(await Promise.all(asked));
}

/**
 * Adds the connectors that a plugin needs and that are not there, in the transaction that adds, enables or
 * updates the plugin. Hold the plugin's lock. Nobody is signed in to them yet: the plugin says so.
 */
export async function bringServers(
  call: Action,
  config: Config,
  settings: ResolvedSettings,
  plugin: Plugin,
  kinds: AddressKinds,
): Promise<void> {
  const { trx, ctx, now } = call;
  const scope = plugin.ownerUserId === null ? 'organization' : 'personal';
  const defaultEffect = settings['connector.defaultEffect'].value;
  const policy = { defaultEffect, allowReadOnly: false, locked: false };
  for (const server of await serversToBring(call, config, settings, plugin)) {
    const taken = new Set((await listConnectors(trx, ctx)).map(({ name }) => name));
    const label = plugin.name === server.name ? plugin.name : `${plugin.name} ${server.name}`;
    const { auth, headerName } = authForServer(server, kinds.get(server.url) ?? 'unknown');
    // What a plugin says is checked like what a person enters.
    const input = CreateConnector.safeParse({
      ...{ scope, transport: 'http', name: freeName(label, taken), displayName: label.slice(0, 120) },
      ...{ url: server.url, auth, ...(headerName !== null && { headerName }) },
    }).data;
    if (input?.transport !== 'http') {
      throw new ApiError(
        'connector_not_allowed',
        `the plugin needs the MCP server "${server.name}", and there cannot be a connector for it`,
      );
    }
    const { name, displayName, url, credentialMode } = input;
    const made = await createConnector(trx, ctx, {
      ...{ ownerUserId: plugin.ownerUserId, name, displayName, transport: 'http', url },
      ...{ command: null, args: [], environment: {}, auth, headerName, credentialVariable: null },
      ...{ credentialMode, policy, now },
      plugin: { id: plugin.id, name: plugin.name, server: server.name },
    });
    if (!made.ok) throw new ApiError('conflict', `a connector with the name "${name}" already exists`);
    const detail = {
      ...{ name, scope, transport: 'http', auth, credentialMode, policy },
      ...{ plugin: plugin.id, server: server.name, via: 'plugin' },
    };
    const target = { type: 'connector', id: made.value.id };
    await appendUserAction(trx, { ...ctx, action: 'connector.create', target, detail }, now);
  }
}

// ------------------------------------------------------------------ Saying how they are

type Problem = { state: PluginServerState; reason: string } | null;

interface Whose {
  /** Whose sign-ins count. */
  userId: string;
  /** Null in the catalogue. */
  harness: HarnessKind | null;
  settings: ResolvedSettings;
}

/** Why no server of the plugin works, whatever its connectors say. */
const wholeProblem = (settings: ResolvedSettings, plugin: Plugin, fits: boolean): Problem =>
  plugin.disabledAt
    ? { state: 'not_allowed', reason: 'the plugin is disabled' }
    : !fits || !pluginAllowed(settings, plugin)
      ? { state: 'not_allowed', reason: 'the plugin is not allowed here' }
      : pluginServersDenied(settings, plugin.contents)
        ? { state: 'not_allowed', reason: 'MCP servers of plugins are turned off here' }
        : null;

const NO_CONNECTOR: Record<NonNullable<ServerNeed['problem']>, string> = {
  missing: 'there is no connector for its address',
  name_taken: 'the session has another connector with the same name',
  unsupported: 'its address has a value of the machine in it; add a connector with the whole address',
};

async function connectorProblem(
  trx: Trx,
  tenant: TenantScope,
  connector: Connector,
  { userId, harness, settings }: Whose,
): Promise<Problem> {
  const { displayName, auth, disabledAt, harnesses, credentialMode } = connector;
  if (disabledAt) return { state: 'disabled', reason: `the connector "${displayName}" is disabled` };
  if (harnesses !== null && !settings['connector.allowHarness'].value) {
    return { state: 'not_allowed', reason: 'connectors of the harness are turned off here' };
  }
  if (!(await lacksCredential(trx, tenant, connector, { userId, harness }))) return null;
  const [state, what] =
    auth === 'oauth'
      ? (['needs_sign_in', 'a sign-in to'] as const)
      : (['needs_credential', 'a credential for'] as const);
  const who = credentialMode === 'shared' ? ', which an administrator adds for everybody' : '';
  return { state, reason: `it needs ${what} "${displayName}"${who}` };
}

async function viewsOf(
  trx: Trx,
  tenant: TenantScope,
  plugin: Plugin,
  needs: readonly ServerNeed[],
  {
    whole,
    remote,
    given,
    ...whose
  }: Whose & {
    /** In the way of all of them. */
    whole: Problem;
    /** In the way of those with an address. */
    remote: Problem;
    /** The variables of the session. Null in the catalogue, where nobody knows them. */
    given: ReadonlySet<string> | null;
  },
): Promise<PluginServerView[]> {
  const views = plugin.contents.servers.map((server): PluginServerView => {
    const variables = missingVariables(server, given ?? new Set());
    const problem: Problem =
      whole ??
      (variables.length === 0
        ? null
        : { state: 'needs_variables', reason: `it needs values for ${variables.join(', ')}` });
    return {
      ...{ name: server.name, place: 'machine', url: null, connector: null, variables },
      ...{ state: problem?.state ?? 'ready', reason: problem?.reason ?? null },
    };
  });
  for (const server of plugin.contents.remoteServers) {
    const need = needs.find((one) => one.plugin.id === plugin.id && one.server.name === server.name);
    const used = need?.connector && (await getConnector(trx, tenant, need.connector.id));
    const problem =
      whole ??
      remote ??
      (used
        ? await connectorProblem(trx, tenant, used, whose)
        : { state: need?.problem ?? 'missing', reason: NO_CONNECTOR[need?.problem ?? 'missing'] });
    views.push({
      ...{ name: server.name, place: 'connector', url: server.url, variables: [] },
      connector: used
        ? {
            ...{ id: used.id, name: used.name, displayName: used.displayName },
            own: used.plugin?.id === plugin.id,
          }
        : null,
      ...{ state: problem?.state ?? 'ready', reason: problem?.reason ?? null },
    });
  }
  return views;
}

/** By plugin, its servers as they would be in a new session of the caller. */
export async function catalogueServers(
  { trx, ctx }: Pick<Action, 'trx' | 'ctx'>,
  config: SettingsConfig,
  plugins: readonly Plugin[],
): Promise<Map<string, PluginServerView[]>> {
  const mayConnect = allows(ctx, 'connector.use');
  const candidates =
    mayConnect && plugins.some(({ contents }) => contents.remoteServers.length > 0)
      ? await listServerCandidates(trx, ctx, ctx.userId)
      : [];
  const known = new Map<string | null, ResolvedSettings>();
  const views = new Map<string, PluginServerView[]>();
  for (const plugin of plugins) {
    const { projectId, contents } = plugin;
    if (contents.servers.length + contents.remoteServers.length === 0) {
      views.set(plugin.id, []);
      continue;
    }
    const whose = { userId: ctx.userId, ...(projectId !== null && { projectId }) };
    const settings = known.get(projectId) ?? (await loadSettings(trx, ctx, config, whose));
    known.set(projectId, settings);
    const allowPersonal = settings['connector.allowPersonal'].value;
    const needs = connectorsForPlugins([plugin], candidates, { chosen: [], harness: null, allowPersonal });
    views.set(
      plugin.id,
      await viewsOf(trx, ctx, plugin, needs, {
        ...{ userId: ctx.userId, harness: null, settings, given: null },
        whole: wholeProblem(settings, plugin, true),
        remote: mayConnect ? null : { state: 'not_allowed', reason: 'you may not use connectors' },
      }),
    );
  }
  return views;
}

interface SessionOf {
  id: string;
  ownerUserId: string;
  projectId: string;
  harness: HarnessKind;
}

/** By plugin, its servers as they are in a session, for its owner. */
export async function sessionServers(
  { trx, ctx, now }: Action,
  config: SettingsConfig,
  session: SessionOf,
  plugins: readonly GrantedPlugin[],
): Promise<Map<string, PluginServerView[]>> {
  const { projectId, ownerUserId: userId, harness } = session;
  const settings = await loadSettings(trx, ctx, config, { projectId, userId });
  const { needs } = await getSessionServers(trx, ctx, session.id);
  const needed = new Set(
    plugins.flatMap(({ contents }) => contents.servers.flatMap((server) => server.needs)),
  );
  const given =
    needed.size === 0 ? new Set<string>() : await variablesOf({ trx, ctx, now }, settings, session, needed);
  const views = new Map<string, PluginServerView[]>();
  for (const plugin of plugins) {
    views.set(
      plugin.id,
      await viewsOf(trx, ctx, plugin, needs, {
        ...{ userId, harness, settings, given },
        whole: wholeProblem(settings, plugin, pluginFits(plugin, session)),
        remote: plugin.withoutConnectors
          ? { state: 'not_allowed', reason: 'whoever gave the session the plugin may not use connectors' }
          : null,
      }),
    );
  }
  return views;
}

/** The names of what the agent of a session finds in its environment. No value is read. */
async function variablesOf(
  { trx, ctx, now }: Action,
  settings: ResolvedSettings,
  session: SessionOf,
  needed: ReadonlySet<string>,
): Promise<Set<string>> {
  const effective = effectiveSecrets(await listSessionSecretBindings(trx, ctx, session));
  const given = new Set(effective.environment.keys());
  if (effective.awsSourceId !== null) for (const name of AWS_FIELDS) given.add(name);
  if (GITHUB_TOKEN_VARIABLES.some((name) => needed.has(name) && !given.has(name))) {
    const { state } = await planGithubToken(trx, ctx, { session, settings, effective, now });
    if (state === 'given') for (const name of GITHUB_TOKEN_VARIABLES) given.add(name);
  }
  return given;
}
