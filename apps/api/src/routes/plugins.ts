import {
  CreatePlugin,
  Id,
  MAX_PLUGIN_BYTES,
  PluginFilePath,
  type PluginFileView,
  type PluginList,
  PluginListQuery,
  type PluginUpdate,
  PluginUpload,
  type PluginVersionView,
  type PluginView,
  PutSessionPlugins,
  RefreshPlugin,
  type Session,
  SkillGitSource,
  UpdatePlugin,
} from '@yoke/contracts';
import {
  addPluginVersion,
  createPlugin,
  getPlugin,
  getPluginPackage,
  getProject,
  listPlugins,
  listPluginVersions,
  lockPlugin,
  newId,
  type Plugin,
  removePlugin,
  updatePlugin,
} from '@yoke/db';
import {
  canManagePlugin,
  canSeePlugin,
  decodeText,
  isAcknowledged,
  pluginChanges,
  pluginDenial,
  reachesProject,
  type ResolvedSettings,
  skillScope,
} from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction, shortHash } from '../audit.ts';
import { endGrants, type EndingGrant } from '../connector-oauth.ts';
import { removePluginConnectors } from '../connectors.ts';
import type { ApiDependencies } from '../dependencies.ts';
import type { GitAccounts } from '../git-accounts.ts';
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
import {
  lookAtUpload,
  lookForPlugins,
  readRepositoryPlugin,
  type ReadPlugin,
  readUploadedPlugin,
} from '../plugin-import.ts';
import { askAddresses, bringServers, serversToBring } from '../plugin-servers.ts';
import { grantPlugins, pluginRefused, pluginSupport, pluginViews, sessionPluginViews } from '../plugins.ts';
import { loadSettings } from '../settings.ts';
import { chooseSkillRepository, type SkillRepository } from '../skill-import.ts';

const PluginParams = z.object({ pluginId: Id });
const FileQuery = z.object({ path: PluginFilePath });
/** Files in base64. The proxy in front lets 11 MiB through. */
const UPLOAD_BODY = Math.min(Math.ceil((MAX_PLUGIN_BYTES * 4) / 3), 10 * 1024 * 1024);
/** The most of a file that is shown. */
const SHOWN_CHARS = 256 * 1024;

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'secrets' | 'plugins'>;

/** Plugins: skills, commands, subagents, hooks and MCP servers of somebody else (ADR 0047). */
export function registerPluginRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: Deps,
  git: GitAccounts,
): void {
  const { config, plugins: store } = deps;
  const settingsOf = ({ trx, ctx }: TenantCall, projectId?: string): ReturnType<typeof loadSettings> =>
    loadSettings(trx, ctx, config, { userId: ctx.userId, ...(projectId !== undefined && { projectId }) });
  const settingsFor = (call: TenantCall, { projectId }: Plugin) => settingsOf(call, projectId ?? undefined);
  const viewAgain = async (call: TenantCall, id: string): Promise<PluginView> => {
    const plugin = await getPlugin(call.trx, call.ctx, id);
    if (!plugin) throw notFound('plugin');
    return viewOf(call, plugin);
  };
  const viewOf = async (call: TenantCall, plugin: Plugin): Promise<PluginView> => {
    const [view] = await pluginViews(call, config, [plugin]);
    if (!view) throw notFound('plugin');
    return view;
  };

  app.get(
    '/plugins',
    tenant(async (call): Promise<PluginList> => {
      requirePermission(call, 'plugin.use');
      const { projectId } = parse(PluginListQuery, call.request.query);
      const plugins = await listPlugins(call.trx, call.ctx, { projectId });
      const items = plugins.filter((plugin) => canSeePlugin(call.ctx, plugin));
      return {
        items: await pluginViews(call, config, items),
        nextCursor: null,
        harnesses: pluginSupport(),
      };
    }),
  );

  app.get(
    '/plugins/:pluginId',
    tenant(async (call) => viewOf(call, await usablePlugin(call))),
  );

  // So that whoever uses a plugin can read what it runs.
  app.get(
    '/plugins/:pluginId/file',
    tenant(async (call): Promise<PluginFileView> => {
      const { path } = parse(FileQuery, call.request.query);
      const { id: pluginId, version } = await usablePlugin(call);
      const found = await getPluginPackage(call.trx, call.ctx, store, { pluginId, version });
      const file = found?.files.find((one) => one.path === path);
      if (!file) throw notFound('file');
      const bytes = Buffer.from(file.content, 'base64');
      return {
        path,
        bytes: bytes.length,
        // Null for a picture and the like.
        text: decodeText(bytes)?.slice(0, SHOWN_CHARS) ?? null,
        truncated: bytes.length > SHOWN_CHARS,
      };
    }),
  );

  // ---------------------------------------------------------------- Looking

  /** Whoever may add none has nothing to look for. */
  async function mayLook(call: TenantCall, from: 'git' | 'upload'): Promise<ResolvedSettings> {
    requirePermission(call, 'plugin.use');
    requirePermission(call, 'plugin.manage_own');
    const settings = await settingsOf(call);
    requireSetting(settings, { from, personal: false });
    return settings;
  }

  app.post('/plugins/look', async (request, reply) => {
    const source = parse(SkillGitSource, request.body);
    const { ctx, repository, maxBytes } = await runInTenant(deps, request, reply, async (call) => {
      const settings = await mayLook(call, 'git');
      const chosen = await chooseSkillRepository(call, config, settings, source);
      requireSetting(settings, { from: 'git', personal: false, repository: chosen });
      return { ctx: call.ctx, repository: chosen, maxBytes: settings['plugin.maxBytes'].value };
    });
    return lookForPlugins(git, ctx, repository, maxBytes);
  });

  app.post(
    '/plugins/read',
    { bodyLimit: UPLOAD_BODY },
    tenant(async (call) => {
      const settings = await mayLook(call, 'upload');
      return lookAtUpload(parse(PluginUpload, call.request.body), settings['plugin.maxBytes'].value);
    }),
  );

  // ---------------------------------------------------------------- Adding

  app.post('/plugins', { bodyLimit: UPLOAD_BODY }, async (request, reply) => {
    const input = parse(CreatePlugin, request.body);
    const personal = input.scope === 'personal';
    /** Who may add it is asked before the host is, and again when it is stored. */
    const check = async (call: TenantCall, repository?: SkillRepository): Promise<ResolvedSettings> => {
      const { trx, ctx } = call;
      requirePermission(call, 'plugin.use');
      requirePermission(call, personal ? 'plugin.manage_own' : 'plugin.manage_shared');
      if (input.projectId !== undefined) {
        const project = reachesProject(ctx, input.projectId) && (await getProject(trx, ctx, input.projectId));
        if (!project) throw notFound('project');
      }
      const settings = await settingsOf(call, input.projectId);
      requireSetting(settings, { from: input.from, personal, ...(repository && { repository }) });
      return settings;
    };
    let read: ReadPlugin;
    if (input.from === 'git') {
      const { source, commit } = input;
      const { ctx, maxBytes, repository } = await runInTenant(deps, request, reply, async (call) => {
        const settings = await check(call);
        const chosen = await chooseSkillRepository(call, config, settings, source);
        await check(call, chosen);
        return { ctx: call.ctx, maxBytes: settings['plugin.maxBytes'].value, repository: chosen };
      });
      read = await readRepositoryPlugin(git, ctx, repository, { commit, maxBytes });
    } else {
      const maxBytes = await runInTenant(
        deps,
        request,
        reply,
        async (call) => (await check(call))['plugin.maxBytes'].value,
      );
      read = readUploadedPlugin(input.upload, input.path, maxBytes);
    }
    const { runs } = read.contents;
    if (!isAcknowledged(read.contents, input.acknowledge)) throw notAcknowledged(runs);

    const servers = await runInTenant(deps, request, reply, async (call) => {
      const { name, projectId = null } = input;
      const ownerUserId = personal ? call.ctx.userId : null;
      // None has this ID yet, so nothing is its own.
      const planned = { id: newId(), name, ownerUserId, projectId, contents: read.contents };
      return serversToBring(call, config, await check(call), planned);
    });
    const kinds = await askAddresses(config, servers);

    return runInTenant(deps, request, reply, async (call) => {
      const { trx, ctx, now } = call;
      const settings = await check(call);
      await stayMember(call);
      reply.code(201);
      return idempotent(call, input, async () => {
        const { name, scope, projectId = null, onByDefault } = input;
        const created = await createPlugin(trx, ctx, store, {
          ...{ name, projectId, onByDefault, ...read, now },
          ownerUserId: personal ? ctx.userId : null,
        });
        if (!created.ok) throw new ApiError('conflict', 'a plugin with this name already exists');
        const { id, digest } = created.value;
        await audit(call, 'create', id, {
          ...{ name, scope, projectId, onByDefault, digest: shortHash(digest), origin: read.origin },
          ...counts(read),
          acknowledged: runs && shortHash(runs),
        });
        await bringServers(call, config, settings, created.value, kinds);
        return viewOf(call, created.value);
      });
    });
  });

  // ---------------------------------------------------------------- Changing

  app.patch('/plugins/:pluginId', async (request, reply) => {
    const { status, onByDefault } = parse(UpdatePlugin, request.body);
    const isGiven = status === 'active' || onByDefault === true;
    const servers = await runInTenant(deps, request, reply, async (call) => {
      const plugin = await manageablePlugin(call);
      return isGiven ? serversToBring(call, config, await settingsFor(call, plugin), plugin) : [];
    });
    const kinds = await askAddresses(config, servers);
    return runInTenant(deps, request, reply, async (call) => {
      const { trx, ctx, now } = call;
      const plugin = await manageablePlugin(call);
      const disabled = status === undefined ? undefined : status === 'disabled';
      await updatePlugin(trx, ctx, plugin, { onByDefault, disabled, now });
      await audit(call, 'update', plugin.id, {
        ...(status && { status }),
        ...(onByDefault !== undefined && { onByDefault }),
      });
      if (isGiven) await bringServers(call, config, await settingsFor(call, plugin), plugin, kinds);
      return viewAgain(call, plugin.id);
    });
  });

  /**
   * Reads the repository of a plugin again, as the caller, who may be another person than the one who added
   * it. Without a commit: where the branch or tag is now.
   */
  async function readAgain(
    request: Parameters<typeof runInTenant>[1],
    reply: Parameters<typeof runInTenant>[2],
    commit?: string,
  ): Promise<{ plugin: Plugin; read: ReadPlugin }> {
    const { ctx, plugin, repository, maxBytes } = await runInTenant(deps, request, reply, async (call) => {
      const current = await manageablePlugin(call);
      const { origin } = current;
      if (origin.kind !== 'git') {
        throw new ApiError('conflict', 'this version did not come from a repository');
      }
      const settings = await settingsOf(call, current.projectId ?? undefined);
      const { host, fullName, url, ref, path, authenticated } = origin;
      const source = SkillGitSource.parse({
        ...{ host, path, ...(ref !== null && { ref }) },
        ...(authenticated ? { fullName } : { url }),
      });
      const chosen = await chooseSkillRepository(call, config, settings, source);
      const personal = current.ownerUserId !== null;
      requireSetting(settings, { from: 'git', personal, repository: chosen });
      return {
        ctx: call.ctx,
        plugin: current,
        repository: chosen,
        maxBytes: settings['plugin.maxBytes'].value,
      };
    });
    return { plugin, read: await readRepositoryPlugin(git, ctx, repository, { commit, maxBytes }) };
  }

  // What an update would change. Nothing is stored: what runs on machines never changes unseen.
  app.post('/plugins/:pluginId/look', async (request, reply): Promise<PluginUpdate> => {
    const { plugin, read } = await readAgain(request, reply);
    const { origin } = read;
    const changes = pluginChanges(plugin.contents, read.contents);
    const commit = origin.kind === 'git' ? origin.commit : '';
    const before = plugin.origin.kind === 'git' ? plugin.origin.commit : '';
    return { commit, changed: commit !== before, contents: read.contents, ...changes };
  });

  app.post('/plugins/:pluginId/refresh', async (request, reply) => {
    const { commit, acknowledge } = parse(RefreshPlugin, request.body);
    const { plugin: before, read } = await readAgain(request, reply, commit);
    const { runs } = read.contents;
    if (!isAcknowledged(read.contents, acknowledge, before.contents)) throw notAcknowledged(runs);
    const servers = await runInTenant(deps, request, reply, async (call) =>
      serversToBring(call, config, await settingsFor(call, before), { ...before, contents: read.contents }),
    );
    const kinds = await askAddresses(config, servers);
    const updated = await runInTenant(deps, request, reply, async (call) => {
      const { trx, ctx, now } = call;
      let ending: EndingGrant[] = [];
      const plugin = await manageablePlugin(call);
      if (plugin.digest !== before.digest) {
        throw new ApiError(
          'conflict',
          'somebody changed the plugin meanwhile; look at the new version first',
        );
      }
      if (await addPluginVersion(trx, ctx, store, plugin, { ...read, now, onlyIfChanged: true })) {
        await audit(call, 'refresh', plugin.id, {
          ...{ version: plugin.version + 1, origin: read.origin, ...counts(read) },
          ...(runs !== before.contents.runs && { acknowledged: runs && shortHash(runs) }),
        });
        ending = await removePluginConnectors(deps, call, plugin.id, read.contents.remoteServers);
      }
      const current = await getPlugin(trx, ctx, plugin.id);
      if (!current) throw notFound('plugin');
      // Also without a change: somebody may have deleted the connector that it used.
      await bringServers(call, config, await settingsFor(call, current), current, kinds);
      return { ctx, ending, view: await viewOf(call, current) };
    });
    await endGrants(deps, updated.ctx, updated.ending, request.log);
    return updated.view;
  });

  // Its connectors go with it, and so do everybody's credentials for them. One that another plugin needs
  // stays as that one's.
  app.delete('/plugins/:pluginId', async (request, reply) => {
    const removed = await runInTenant(deps, request, reply, async (call) => {
      const { trx, ctx, now } = call;
      const plugin = await manageablePlugin(call);
      const ending = await removePluginConnectors(deps, call, plugin.id);
      await removePlugin(trx, ctx, store, { id: plugin.id, now });
      await audit(call, 'remove', plugin.id, { name: plugin.name, scope: skillScope(plugin) });
      return { ctx, ending };
    });
    await endGrants(deps, removed.ctx, removed.ending, request.log);
    return reply.code(204).send();
  });

  app.get(
    '/plugins/:pluginId/versions',
    tenant(async (call) => {
      const plugin = await usablePlugin(call);
      const items = (await listPluginVersions(call.trx, call.ctx, plugin.id)).map(
        ({ id: _id, createdAt, ...version }): PluginVersionView => ({
          ...version,
          createdAt: createdAt.toISOString(),
        }),
      );
      return { items, nextCursor: null };
    }),
  );

  // ---------------------------------------------------------------- Sessions

  const sessionPlugins = async (call: TenantCall, session: Session) => ({
    items: await sessionPluginViews(call, config, session),
    nextCursor: null,
  });

  app.get(
    '/sessions/:sessionId/plugins',
    tenant(async (call) => sessionPlugins(call, await readableSession(call, sessionIdOf(call.request)))),
  );

  // The agent has the new set from its next turn on.
  app.put(
    '/sessions/:sessionId/plugins',
    tenant(async (call) => {
      const session = await writableSession(call, sessionIdOf(call.request), 'plugin.use');
      const { pluginIds } = parse(PutSessionPlugins, call.request.body);
      await grantPlugins(call, await settingsOf(call, session.projectId), session, pluginIds);
      return sessionPlugins(call, session);
    }),
  );
}

function requireSetting(settings: ResolvedSettings, wish: Parameters<typeof pluginDenial>[1]): void {
  const denial = pluginDenial(settings, wish);
  if (denial) throw pluginRefused(settings, denial);
}

const notAcknowledged = (runs: string | null): ApiError =>
  new ApiError(
    'conflict',
    'the plugin runs commands on machines without asking; look at them and confirm that you have',
    { details: { reason: 'not_acknowledged', runs } },
  );

const counts = ({ contents }: ReadPlugin) => ({
  hooks: contents.hooks.length,
  servers: contents.servers.length,
  scripts: contents.scripts.length,
});

/** One the caller may use. Another user's personal plugin looks like one that does not exist. */
async function usablePlugin(call: TenantCall, lock = false): Promise<Plugin> {
  requirePermission(call, 'plugin.use');
  const { pluginId } = parse(PluginParams, call.request.params);
  const plugin = await (lock ? lockPlugin : getPlugin)(call.trx, call.ctx, pluginId);
  if (!plugin || !canSeePlugin(call.ctx, plugin)) throw notFound('plugin');
  return plugin;
}

/** One the caller may change, locked until the transaction ends. */
async function manageablePlugin(call: TenantCall): Promise<Plugin> {
  const plugin = await usablePlugin(call, true);
  if (!canManagePlugin(call.ctx, plugin)) {
    const permission = plugin.ownerUserId === null ? 'plugin.manage_shared' : 'plugin.manage_own';
    requirePermission(call, permission, { type: 'plugin', id: plugin.id });
  }
  return plugin;
}

/** Names what changed, and never the content. */
async function audit(
  { trx, ctx, now }: TenantCall,
  what: 'create' | 'update' | 'refresh' | 'remove',
  id: string,
  detail: Record<string, unknown>,
): Promise<void> {
  const action = `plugin.${what}` as const;
  await appendUserAction(trx, { ...ctx, action, target: { type: 'plugin', id }, detail }, now);
}
