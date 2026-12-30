import { createHash } from 'node:crypto';
import {
  type SkillContent,
  type SkillOrigin,
  SkillPackage,
  type TurnSkill,
  type UserRef,
} from '@yoke/contracts';
import { err, ok, type Result, skillBytes, skillPackage } from '@yoke/domain';
import { sql } from 'kysely';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newId, toJson } from '../values.ts';

/**
 * Where the content of skill versions is: one package each, that never changes. Everything else about a
 * version stays in `skill_versions`.
 */
export interface SkillStore {
  put(trx: Trx, tenant: TenantScope, versionId: string, content: Uint8Array): Promise<void>;
  /** From `offset`, at most `length` bytes; all of them without a range. */
  read(
    trx: Trx,
    tenant: TenantScope,
    versionId: string,
    range?: { offset: number; length: number },
  ): Promise<Uint8Array | undefined>;
  remove(trx: Trx, tenant: TenantScope, versionIds: readonly string[]): Promise<void>;
}

export const databaseSkillStore: SkillStore = {
  async put(trx, tenant, versionId, content) {
    await trx
      .insertInto('skill_contents')
      .values({
        version_id: versionId,
        organization_id: tenant.organizationId,
        content: Buffer.from(content.buffer, content.byteOffset, content.byteLength),
      })
      .execute();
  },
  async read(trx, tenant, versionId, range) {
    const row = await trx
      .selectFrom('skill_contents')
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
      .deleteFrom('skill_contents')
      .where('organization_id', '=', tenant.organizationId)
      .where('version_id', 'in', versionIds)
      .execute();
  },
};

/** A skill with its current version. */
export interface Skill {
  id: string;
  /** Set for a personal skill. */
  ownerUserId: string | null;
  /** Set for a skill of one project. */
  projectId: string | null;
  name: string;
  onByDefault: boolean;
  version: number;
  versionId: string;
  description: string;
  whenToUse: string;
  origin: SkillOrigin;
  fileCount: number;
  bytes: number;
  packageBytes: number;
  digest: string;
  createdAt: Date;
  updatedAt: Date;
  disabledAt: Date | null;
}

const currentSkills = (trx: Trx, tenant: TenantScope) =>
  trx
    .selectFrom('skills as s')
    .innerJoin('skill_versions as v', (join) =>
      join.onRef('v.skill_id', '=', 's.id').onRef('v.version', '=', 's.current_version'),
    )
    .where('s.organization_id', '=', tenant.organizationId)
    .where('s.removed_at', 'is', null)
    .select([
      's.id',
      's.owner_user_id as ownerUserId',
      's.project_id as projectId',
      's.name',
      's.on_by_default as onByDefault',
      's.current_version as version',
      'v.id as versionId',
      'v.description',
      'v.when_to_use as whenToUse',
      'v.origin',
      'v.file_count as fileCount',
      'v.bytes',
      'v.package_bytes as packageBytes',
      'v.digest',
      's.created_at as createdAt',
      's.updated_at as updatedAt',
      's.disabled_at as disabledAt',
    ]);

interface NewVersion {
  content: SkillContent;
  origin: SkillOrigin;
  now: Date;
}

const digestOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Stores a version. The caller has checked the content, and moves `current_version`. */
async function insertVersion(
  trx: Trx,
  ctx: TenantContext,
  store: SkillStore,
  skill: { id: string; name: string; version: number },
  { content, origin, now }: NewVersion,
): Promise<void> {
  const bytes = skillPackage(skill.name, content);
  const id = newId();
  await trx
    .insertInto('skill_versions')
    .values({
      id,
      organization_id: ctx.organizationId,
      skill_id: skill.id,
      version: skill.version,
      description: content.description,
      when_to_use: content.whenToUse,
      origin: toJson(origin),
      file_count: content.files.length,
      bytes: skillBytes(content),
      package_bytes: bytes.length,
      digest: digestOf(bytes),
      created_by: ctx.userId,
      created_at: now,
    })
    .execute();
  await store.put(trx, ctx, id, bytes);
}

export interface NewSkill extends NewVersion {
  ownerUserId: string | null;
  projectId: string | null;
  name: string;
  onByDefault: boolean;
}

/** Refuses a name that is in use in the same scope. */
export async function createSkill(
  trx: Trx,
  ctx: TenantContext,
  store: SkillStore,
  input: NewSkill,
): Promise<Result<Skill, 'name_taken'>> {
  const created = await trx
    .insertInto('skills')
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
  return ok(await currentSkills(trx, ctx).where('s.id', '=', created.id).executeTakeFirstOrThrow());
}

/**
 * Those that somebody can use, by name: the organization's, their own, and those of projects. With
 * `projectId` only of that project.
 */
export async function listSkills(
  trx: Trx,
  ctx: TenantContext,
  { projectId }: { projectId?: string | undefined } = {},
): Promise<Skill[]> {
  let query = currentSkills(trx, ctx).where(({ eb, or }) =>
    or([eb('s.owner_user_id', 'is', null), eb('s.owner_user_id', '=', ctx.userId)]),
  );
  if (projectId !== undefined) {
    query = query.where(({ eb, or }) =>
      or([eb('s.project_id', 'is', null), eb('s.project_id', '=', projectId)]),
    );
  }
  return query.orderBy('s.name').orderBy('s.id').execute();
}

/** Check with the domain whether the caller may see it. */
export const getSkill = (trx: Trx, tenant: TenantScope, id: string): Promise<Skill | undefined> =>
  currentSkills(trx, tenant).where('s.id', '=', id).executeTakeFirst();

/** `getSkill`, and nobody else changes it before this transaction ends. */
export async function lockSkill(trx: Trx, tenant: TenantScope, id: string): Promise<Skill | undefined> {
  await trx
    .selectFrom('skills')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .forUpdate()
    .execute();
  return getSkill(trx, tenant, id);
}

/** Lock the skill first. */
export async function updateSkill(
  trx: Trx,
  tenant: TenantScope,
  skill: Skill,
  change: { onByDefault?: boolean | undefined; disabled?: boolean | undefined; now: Date },
): Promise<void> {
  const disabled = change.disabled ?? skill.disabledAt !== null;
  await trx
    .updateTable('skills')
    .set({
      on_by_default: change.onByDefault ?? skill.onByDefault,
      disabled_at: disabled ? (skill.disabledAt ?? change.now) : null,
      updated_at: change.now,
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', skill.id)
    .execute();
}

/**
 * Makes the next version and lets the skill be that one. Lock the skill first. False when `onlyIfChanged`
 * was asked for and the content is what it is already.
 */
export async function addSkillVersion(
  trx: Trx,
  ctx: TenantContext,
  store: SkillStore,
  skill: Skill,
  { onlyIfChanged = false, ...input }: NewVersion & { onlyIfChanged?: boolean },
): Promise<boolean> {
  if (onlyIfChanged && digestOf(skillPackage(skill.name, input.content)) === skill.digest) return false;
  const version = skill.version + 1;
  await insertVersion(trx, ctx, store, { id: skill.id, name: skill.name, version }, input);
  await trx
    .updateTable('skills')
    .set({ current_version: version, updated_at: input.now })
    .where('organization_id', '=', ctx.organizationId)
    .where('id', '=', skill.id)
    .execute();
  return true;
}

/**
 * Removes a skill from everywhere, and its content for good. That it was there, and which turns had it,
 * stays known.
 */
export async function removeSkill(
  trx: Trx,
  tenant: TenantScope,
  store: SkillStore,
  { id, now }: { id: string; now: Date },
): Promise<void> {
  await trx
    .deleteFrom('session_skills')
    .where('organization_id', '=', tenant.organizationId)
    .where('skill_id', '=', id)
    .execute();
  const versions = await trx
    .selectFrom('skill_versions')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('skill_id', '=', id)
    .execute();
  await store.remove(
    trx,
    tenant,
    versions.map((version) => version.id),
  );
  await trx
    .updateTable('skills')
    .set({ removed_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .execute();
}

export interface SkillVersion {
  id: string;
  version: number;
  origin: SkillOrigin;
  fileCount: number;
  bytes: number;
  /** Null when they are no longer a member. */
  createdBy: UserRef | null;
  createdAt: Date;
}

/** The newest first. */
export async function listSkillVersions(
  trx: Trx,
  tenant: TenantScope,
  skillId: string,
): Promise<SkillVersion[]> {
  const rows = await trx
    .selectFrom('skill_versions as v')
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
    .where('v.skill_id', '=', skillId)
    .orderBy('v.version', 'desc')
    .limit(100)
    .execute();
  return rows.map(({ userId, email, displayName, ...row }) => ({
    ...row,
    createdBy: userId === null ? null : { id: userId, email: email ?? '', displayName: displayName ?? '' },
  }));
}

/** Undefined when there is no such version. */
export async function getSkillContent(
  trx: Trx,
  tenant: TenantScope,
  store: SkillStore,
  { skillId, version }: { skillId: string; version: number },
): Promise<SkillContent | undefined> {
  const row = await trx
    .selectFrom('skill_versions')
    .select('id')
    .where('organization_id', '=', tenant.organizationId)
    .where('skill_id', '=', skillId)
    .where('version', '=', version)
    .executeTakeFirst();
  const bytes = row && (await store.read(trx, tenant, row.id));
  if (!bytes) return undefined;
  const { name: _name, ...content } = SkillPackage.parse(JSON.parse(Buffer.from(bytes).toString()));
  return content;
}

// ------------------------------------------------------------------ Sessions and turns

export type GrantedSkill = Skill & { grantedAt: Date };

/** By name, disabled ones included. */
export const listSessionSkills = (
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<GrantedSkill[]> =>
  currentSkills(trx, tenant)
    .innerJoin('session_skills as g', 'g.skill_id', 's.id')
    .select('g.granted_at as grantedAt')
    .where('g.session_id', '=', sessionId)
    .orderBy('s.name')
    .execute();

/**
 * Replaces the session's skills. Lock the session, and check that every one of them fits it and that no two
 * have the same name.
 */
export async function setSessionSkills(
  trx: Trx,
  ctx: TenantContext,
  input: { sessionId: string; skills: readonly Pick<Skill, 'id' | 'name'>[]; now: Date },
): Promise<{ granted: string[]; revoked: string[] }> {
  const before = await trx
    .selectFrom('session_skills')
    .select('skill_id')
    .where('organization_id', '=', ctx.organizationId)
    .where('session_id', '=', input.sessionId)
    .execute();
  const had = new Set(before.map(({ skill_id }) => skill_id));
  const wanted = new Set(input.skills.map(({ id }) => id));
  const revoked = [...had].filter((id) => !wanted.has(id));
  const added = input.skills.filter(({ id }) => !had.has(id));
  if (revoked.length > 0) {
    await trx
      .deleteFrom('session_skills')
      .where('organization_id', '=', ctx.organizationId)
      .where('session_id', '=', input.sessionId)
      .where('skill_id', 'in', revoked)
      .execute();
  }
  if (added.length > 0) {
    await trx
      .insertInto('session_skills')
      .values(
        added.map(({ id, name }) => ({
          organization_id: ctx.organizationId,
          session_id: input.sessionId,
          skill_id: id,
          skill_name: name,
          granted_by: ctx.userId,
          granted_at: input.now,
        })),
      )
      .execute();
  }
  return { granted: added.map(({ id }) => id), revoked };
}

/** Writes down which versions a turn is given. The same turn can be sent again, after a crash. */
export async function giveTurnSkills(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, turnId, skills }: { sessionId: string; turnId: string; skills: readonly Skill[] },
): Promise<TurnSkill[]> {
  await trx
    .deleteFrom('turn_skills')
    .where('organization_id', '=', tenant.organizationId)
    .where('turn_id', '=', turnId)
    .execute();
  if (skills.length > 0) {
    await trx
      .insertInto('turn_skills')
      .values(
        skills.map(({ versionId }) => ({
          organization_id: tenant.organizationId,
          session_id: sessionId,
          turn_id: turnId,
          version_id: versionId,
        })),
      )
      .execute();
  }
  return skills.map(({ versionId, name, digest, packageBytes }) => ({
    id: versionId,
    name,
    digest,
    bytes: packageBytes,
  }));
}

/** Whether a turn of the session was given this version. */
export async function turnHasSkill(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, turnId, versionId }: { sessionId: string; turnId: string; versionId: string },
): Promise<boolean> {
  const row = await trx
    .selectFrom('turn_skills')
    .select('turn_id')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('turn_id', '=', turnId)
    .where('version_id', '=', versionId)
    .executeTakeFirst();
  return row !== undefined;
}
