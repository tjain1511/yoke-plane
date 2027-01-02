import { createHash } from 'node:crypto';
import {
  type PluginContents,
  type PluginOrigin,
  PluginPackage,
  type TurnPlugin,
  type UserRef,
} from '@yoke/contracts';
import { err, ok, type Result, pluginPackageBytes } from '@yoke/domain';
import { sql } from 'kysely';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newId, toJson } from '../values.ts';
import { notifyConnectorChange } from './connectors.ts';
import type { SkillStore as ContentStore } from './skills.ts';

/** The packages of plugin versions, kept as those of skills. */
export const databasePluginStore: ContentStore = {
  async put(trx, tenant, versionId, content) {
    await trx
      .insertInto('plugin_contents')
      .values({
        version_id: versionId,
        organization_id: tenant.organizationId,
        content: Buffer.from(content.buffer, content.byteOffset, content.byteLength),
      })
      .execute();
  },
  async read(trx, tenant, versionId, range) {
    const row = await trx
      .selectFrom('plugin_contents')
      .select(
        range
          ? sql<Buffer>`substring(content from ${range.offset + 1}::integer for ${range.length}::integer)`.as(
              'content',
            )
          : 'content',
      )
      .where('organization_id', '=', tenant.organizationId)
      .where('version_id', '=', versionId)
      .executeTakeFirst();
    return row?.content;
  },
  async remove(trx, tenant, versionIds) {
    if (versionIds.length === 0) return;
    await trx
      .deleteFrom('plugin_contents')
      .where('organization_id', '=', tenant.organizationId)
      .where('version_id', 'in', versionIds)
      .execute();
  },
};

/** A plugin with its current version. */
export interface Plugin {
  id: string;
  /** Set for a personal plugin. */
  ownerUserId: string | null;
  /** Set for a plugin of one project. */
  projectId: string | null;
  name: string;
  onByDefault: boolean;
  version: number;
  versionId: string;
  contents: PluginContents;
  origin: PluginOrigin;
  fileCount: number;
  bytes: number;
  packageBytes: number;
  digest: string;
  createdAt: Date;
  updatedAt: Date;
  disabledAt: Date | null;
}

const currentPlugins = (trx: Trx, tenant: TenantScope) =>
  trx
    .selectFrom('plugins as p')
    .innerJoin('plugin_versions as v', (join) =>
      join.onRef('v.plugin_id', '=', 'p.id').onRef('v.version', '=', 'p.current_version'),
    )
    .where('p.organization_id', '=', tenant.organizationId)
    .where('p.removed_at', 'is', null)
    .select([
      'p.id',
      'p.owner_user_id as ownerUserId',
      'p.project_id as projectId',
      'p.name',
      'p.on_by_default as onByDefault',
      'p.current_version as version',
      'v.id as versionId',
      'v.contents',
      'v.origin',
      'v.file_count as fileCount',
      'v.bytes',
      'v.package_bytes as packageBytes',
      'v.digest',
      'p.created_at as createdAt',
      'p.updated_at as updatedAt',
      'p.disabled_at as disabledAt',
    ]);

interface NewVersion {
  package: PluginPackage;
  /** What is known about the package without reading it. */
  contents: PluginContents;
  origin: PluginOrigin;
  now: Date;
}

const digestOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Stores a version. The caller has checked the content, and moves `current_version`. */
async function insertVersion(
  trx: Trx,
  ctx: TenantContext,
  store: ContentStore,
  plugin: { id: string; name: string; version: number },
  { package: content, contents, origin, now }: NewVersion,
): Promise<void> {
  const bytes = pluginPackageBytes({ ...content, name: plugin.name });
  const id = newId();
  await trx
    .insertInto('plugin_versions')
    .values({
      id,
      organization_id: ctx.organizationId,
      plugin_id: plugin.id,
      version: plugin.version,
      contents: toJson(contents),
      origin: toJson(origin),
      file_count: content.files.length,
      bytes: content.files.reduce((sum, file) => sum + Buffer.byteLength(file.content, 'base64'), 0),
      package_bytes: bytes.length,
      digest: digestOf(bytes),
      created_by: ctx.userId,
      created_at: now,
    })
    .execute();
  await store.put(trx, ctx, id, bytes);
}

export interface NewPlugin extends NewVersion {
  ownerUserId: string | null;
  projectId: string | null;
  name: string;
  onByDefault: boolean;
}

/** Refuses a name that is in use in the same scope. */
export async function createPlugin(
  trx: Trx,
  ctx: TenantContext,
  store: ContentStore,
  input: NewPlugin,
): Promise<Result<Plugin, 'name_taken'>> {
  const created = await trx
    .insertInto('plugins')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      owner_user_id: input.ownerUserId,
      project_id: input.projectId,
      name: input.name,
      on_by_default: input.onByDefault,
      current_version: 1,
      created_by: ctx.userId,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflict((conflict) => conflict.doNothing())
    .returning('id')
    .executeTakeFirst();
  if (!created) return err('name_taken');
  await insertVersion(trx, ctx, store, { id: created.id, name: input.name, version: 1 }, input);
  return ok(await currentPlugins(trx, ctx).where('p.id', '=', created.id).executeTakeFirstOrThrow());
}

/**
 * Those that somebody can use, by name: the organization's, their own, and those of projects. With
 * `projectId` only of that project.
 */
export async function listPlugins(
  trx: Trx,
  ctx: TenantContext,
  { projectId }: { projectId?: string | undefined } = {},
): Promise<Plugin[]> {
  let query = currentPlugins(trx, ctx).where((eb) =>
    eb.or([eb('p.owner_user_id', 'is', null), eb('p.owner_user_id', '=', ctx.userId)]),
  );
  if (projectId !== undefined) {
    query = query.where((eb) => eb.or([eb('p.project_id', 'is', null), eb('p.project_id', '=', projectId)]));
  }
  return query.orderBy('p.name').orderBy('p.id').execute();
}

/** Those that belong to one person, or to none, disabled ones included, the oldest first. */
export const listPluginsOwnedBy = (
  trx: Trx,
  tenant: TenantScope,
  ownerUserId: string | null,
): Promise<Plugin[]> =>
  currentPlugins(trx, tenant)
    .where('p.owner_user_id', ownerUserId === null ? 'is' : '=', ownerUserId)
    .orderBy('p.created_at')
    .orderBy('p.id')
    .execute();

/** Check with the domain whether the caller may see it. */
export const getPlugin = (trx: Trx, tenant: TenantScope, id: string): Promise<Plugin | undefined> =>
  currentPlugins(trx, tenant).where('p.id', '=', id).executeTakeFirst();

/** `getPlugin`, and nobody else changes it before this transaction ends. */
export async function lockPlugin(trx: Trx, tenant: TenantScope, id: string): Promise<Plugin | undefined> {
  await trx
    .selectFrom('plugins')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .forUpdate()
    .execute();
  return getPlugin(trx, tenant, id);
}

/** Lock the plugin first. */
export async function updatePlugin(
  trx: Trx,
  tenant: TenantScope,
  plugin: Plugin,
  change: { onByDefault?: boolean | undefined; disabled?: boolean | undefined; now: Date },
): Promise<void> {
  const disabled = change.disabled ?? plugin.disabledAt !== null;
  await trx
    .updateTable('plugins')
    .set({
      on_by_default: change.onByDefault ?? plugin.onByDefault,
      disabled_at: disabled ? (plugin.disabledAt ?? change.now) : null,
      updated_at: change.now,
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', plugin.id)
    .execute();
  // Its sessions have its connectors with it, or lose them.
  await notifyConnectorChange(trx, tenant);
}

/**
 * Makes the next version and lets the plugin be that one. Lock the plugin first. False when `onlyIfChanged`
 * was asked for and the content is what it is already.
 */
export async function addPluginVersion(
  trx: Trx,
  ctx: TenantContext,
  store: ContentStore,
  plugin: Plugin,
  { onlyIfChanged = false, ...input }: NewVersion & { onlyIfChanged?: boolean },
): Promise<boolean> {
  if (
    onlyIfChanged &&
    digestOf(pluginPackageBytes({ ...input.package, name: plugin.name })) === plugin.digest
  )
    return false;
  const version = plugin.version + 1;
  await insertVersion(trx, ctx, store, { id: plugin.id, name: plugin.name, version }, input);
  await trx
    .updateTable('plugins')
    .set({ current_version: version, updated_at: input.now })
    .where('organization_id', '=', ctx.organizationId)
    .where('id', '=', plugin.id)
    .execute();
  return true;
}

/**
 * Removes a plugin from everywhere, and its content for good. That it was there, and which turns had it,
 * stays known.
 */
export async function removePlugin(
  trx: Trx,
  tenant: TenantScope,
  store: ContentStore,
  { id, now }: { id: string; now: Date },
): Promise<void> {
  await trx
    .deleteFrom('session_plugins')
    .where('organization_id', '=', tenant.organizationId)
    .where('plugin_id', '=', id)
    .execute();
  const versions = await trx
    .selectFrom('plugin_versions')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('plugin_id', '=', id)
    .execute();
  await store.remove(
    trx,
    tenant,
    versions.map((version) => version.id),
  );
  await trx
    .updateTable('plugins')
    .set({ removed_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .execute();
}

export interface PluginVersion {
  id: string;
  version: number;
  origin: PluginOrigin;
  fileCount: number;
  bytes: number;
  /** Null when they are no longer a member. */
  createdBy: UserRef | null;
  createdAt: Date;
}

/** The newest first. */
export async function listPluginVersions(
  trx: Trx,
  tenant: TenantScope,
  pluginId: string,
): Promise<PluginVersion[]> {
  const rows = await trx
    .selectFrom('plugin_versions as v')
    .leftJoin('memberships as m', (join) =>
      join.onRef('m.user_id', '=', 'v.created_by').onRef('m.organization_id', '=', 'v.organization_id'),
    )
    .leftJoin('users as u', 'u.id', 'm.user_id')
    .select([
      'v.id',
      'v.version',
      'v.origin',
      'v.file_count as fileCount',
      'v.bytes',
      'v.created_at as createdAt',
      'u.id as userId',
      'u.email',
      'u.display_name as displayName',
    ])
    .where('v.organization_id', '=', tenant.organizationId)
    .where('v.plugin_id', '=', pluginId)
    .orderBy('v.version', 'desc')
    .limit(100)
    .execute();
  return rows.map(({ userId, email, displayName, ...row }) => ({
    ...row,
    createdBy: userId === null ? null : { id: userId, email: email ?? '', displayName: displayName ?? '' },
  }));
}

/** Undefined when there is no such version. */
export async function getPluginPackage(
  trx: Trx,
  tenant: TenantScope,
  store: ContentStore,
  { pluginId, version }: { pluginId: string; version: number },
): Promise<PluginPackage | undefined> {
  const row = await trx
    .selectFrom('plugin_versions')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('plugin_id', '=', pluginId)
    .where('version', '=', version)
    .executeTakeFirst();
  const bytes = row && (await store.read(trx, tenant, row.id));
  if (!bytes) return undefined;
  return PluginPackage.parse(JSON.parse(Buffer.from(bytes).toString()));
}

// ------------------------------------------------------------------ Sessions and turns

export type GrantedPlugin = Plugin & {
  grantedAt: Date;
  /** Whoever gave it to the session may not use connectors, so the session has none of the plugin's. */
  withoutConnectors: boolean;
};

/** By name, disabled ones included. */
export const listSessionPlugins = (
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<GrantedPlugin[]> =>
  currentPlugins(trx, tenant)
    .innerJoin('session_plugins as g', 'g.plugin_id', 'p.id')
    .select(['g.granted_at as grantedAt', 'g.without_connectors as withoutConnectors'])
    .where('g.session_id', '=', sessionId)
    .orderBy('p.name')
    .execute();

/**
 * Replaces the session's plugins. Lock the session, and check that every one of them fits it and that no two
 * have the same name.
 */
export async function setSessionPlugins(
  trx: Trx,
  ctx: TenantContext,
  input: {
    sessionId: string;
    plugins: readonly Pick<Plugin, 'id' | 'name'>[];
    /** For those that are new to the session. */
    withoutConnectors: boolean;
    now: Date;
  },
): Promise<{ granted: string[]; revoked: string[] }> {
  const before = await trx
    .selectFrom('session_plugins')
    .select('plugin_id')
    .where('organization_id', '=', ctx.organizationId)
    .where('session_id', '=', input.sessionId)
    .execute();
  const had = new Set(before.map(({ plugin_id }) => plugin_id));
  const wanted = new Set(input.plugins.map(({ id }) => id));
  const revoked = [...had].filter((id) => !wanted.has(id));
  const added = input.plugins.filter(({ id }) => !had.has(id));
  if (revoked.length > 0) {
    await trx
      .deleteFrom('session_plugins')
      .where('organization_id', '=', ctx.organizationId)
      .where('session_id', '=', input.sessionId)
      .where('plugin_id', 'in', revoked)
      .execute();
  }
  if (added.length > 0) {
    await trx
      .insertInto('session_plugins')
      .values(
        added.map(({ id, name }) => ({
          organization_id: ctx.organizationId,
          session_id: input.sessionId,
          plugin_id: id,
          plugin_name: name,
          granted_by: ctx.userId,
          granted_at: input.now,
          without_connectors: input.withoutConnectors,
        })),
      )
      .execute();
  }
  if (added.length + revoked.length > 0) await notifyConnectorChange(trx, ctx);
  return { granted: added.map(({ id }) => id), revoked };
}

/** Writes down which versions a turn is given. The same turn can be sent again, after a crash. */
export async function giveTurnPlugins(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, turnId, plugins }: { sessionId: string; turnId: string; plugins: readonly Plugin[] },
): Promise<Omit<TurnPlugin, 'hooks' | 'servers'>[]> {
  await trx
    .deleteFrom('turn_plugins')
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .execute();
  if (plugins.length > 0) {
    await trx
      .insertInto('turn_plugins')
      .values(
        plugins.map(({ versionId }) => ({
          organization_id: tenant.organizationId,
          session_id: sessionId,
          turn_id: turnId,
          version_id: versionId,
        })),
      )
      .execute();
  }
  return plugins.map(({ versionId, name, digest, packageBytes }) => ({
    id: versionId,
    name,
    digest,
    bytes: packageBytes,
  }));
}

/** Whether a turn of the session was given this version. */
export async function turnHasPlugin(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, turnId, versionId }: { sessionId: string; turnId: string; versionId: string },
): Promise<boolean> {
  const row = await trx
    .selectFrom('turn_plugins')
    .select('turn_id')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('turn_id', '=', turnId)
    .where('version_id', '=', versionId)
    .executeTakeFirst();
  return row !== undefined;
}
