import {
  CreateSkill,
  type FoundSkills,
  Id,
  MAX_SKILL_BYTES,
  PutSessionSkills,
  PutSkillContent,
  ReadSkillFolder,
  type SkillContent,
  type SkillDetail,
  SkillGitSource,
  SkillListQuery,
  type SkillOrigin,
  type SkillSourceKind,
  type SkillVersionView,
  type SkillView,
  UpdateSkill,
} from '@yoke/contracts';
import {
  addSkillVersion,
  createSkill,
  getProject,
  getSkill,
  getSkillContent,
  listSessionSkills,
  listSkills,
  listSkillVersions,
  lockSkill,
  removeSkill,
  type Skill,
  updateSkill,
} from '@yoke/db';
import {
  canManageSkill,
  canSeeSkill,
  findSkills,
  reachesProject,
  readSkill,
  type ResolvedSettings,
  SKILL_TEMPLATES,
  skillProblem,
  skillScope,
} from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction, shortHash } from '../audit.ts';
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
import { loadSettings, refusedBy } from '../settings.ts';
import { chooseSkillRepository, lookForSkills, MAX_FOUND, readRepositorySkill } from '../skill-import.ts';
import { grantSkills, personalSkillRefused, sessionSkillView, skillView } from '../skills.ts';
import { readZip, ZipError } from '../zip.ts';

const SkillParams = z.object({ skillId: Id });
const VersionParams = SkillParams.extend({ version: z.coerce.number().int().positive() });

/** A skill as JSON: its files are a third larger there. */
const CONTENT_BODY = Math.ceil((MAX_SKILL_BYTES * 4) / 3) + 512 * 1024;
/** Several skills at once. The proxy in front lets 11 MiB through. */
const FOLDER_BODY = 10 * 1024 * 1024;
const FOLDER_FILES = 500;

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'skills'>;

/** Skills: instructions that every harness reads in its own way (ADR 0041). */
export function registerSkillRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: Deps,
  git: GitAccounts,
): void {
  const { config, skills: store } = deps;
  const settingsOf = ({ trx, ctx }: TenantCall) => loadSettings(trx, ctx, config, { userId: ctx.userId });

  async function detailOf(call: TenantCall, skill: Skill): Promise<SkillDetail> {
    const { trx, ctx } = call;
    const content = await getSkillContent(trx, ctx, store, { skillId: skill.id, version: skill.version });
    if (!content) throw new Error(`version ${String(skill.version)} of skill ${skill.id} has no content`);
    return { ...skillView(call, skill), content };
  }
  const viewAgain = async (call: TenantCall, id: string): Promise<SkillView> => {
    const skill = await getSkill(call.trx, call.ctx, id);
    if (!skill) throw notFound('skill');
    return skillView(call, skill);
  };

  app.get(
    '/skills',
    tenant(async (call) => {
      requirePermission(call, 'skill.use');
      const { projectId } = parse(SkillListQuery, call.request.query);
      const skills = await listSkills(call.trx, call.ctx, { projectId });
      const items = skills.filter((skill) => canSeeSkill(call.ctx, skill));
      return { items: items.map((skill) => skillView(call, skill)), nextCursor: null };
    }),
  );

  app.get(
    '/skills/templates',
    tenant((call) => {
      requirePermission(call, 'skill.use');
      return Promise.resolve({ items: SKILL_TEMPLATES, nextCursor: null });
    }),
  );

  app.get(
    '/skills/:skillId',
    tenant(async (call) => detailOf(call, await usableSkill(call))),
  );

  // ---------------------------------------------------------------- Adding

  app.post('/skills', { bodyLimit: CONTENT_BODY }, async (request, reply) => {
    const input = parse(CreateSkill, request.body);
    /** Who may add it is asked before the host is, and again when it is stored. */
    const check = async (call: TenantCall): Promise<ResolvedSettings> => {
      const { trx, ctx } = call;
      requirePermission(call, 'skill.use');
      const personal = input.scope === 'personal';
      requirePermission(call, personal ? 'skill.manage_own' : 'skill.manage_shared');
      if (input.projectId !== undefined) {
        const project = reachesProject(ctx, input.projectId) && (await getProject(trx, ctx, input.projectId));
        if (!project) throw notFound('project');
      }
      const settings = await settingsOf(call);
      if (personal && !settings['skill.allowPersonal'].value) {
        throw personalSkillRefused(settings['skill.allowPersonal']);
      }
      requireSource(settings, input.from);
      return settings;
    };
    let read: { content: SkillContent; origin: SkillOrigin };
    if (input.from === 'git') {
      const { source, commit } = input;
      const { ctx, maxBytes, repository } = await runInTenant(deps, request, reply, async (call) => {
        const settings = await check(call);
        return {
          ctx: call.ctx,
          maxBytes: settings['skill.maxBytes'].value,
          repository: await chooseSkillRepository(call, config, settings, source),
        };
      });
      read = await readRepositorySkill(git, ctx, repository, { commit, maxBytes });
    } else read = { content: input.content, origin: { kind: input.from } };

    return runInTenant(deps, request, reply, async (call) => {
      const { trx, ctx, now } = call;
      const settings = await check(call);
      await stayMember(call);
      reply.code(201);
      return idempotent(call, input, async () => {
        requireContent(settings, read.content);
        const { name, scope, projectId = null, onByDefault } = input;
        const created = await createSkill(trx, ctx, store, {
          ...{ name, projectId, onByDefault, ...read, now },
          ownerUserId: scope === 'personal' ? ctx.userId : null,
        });
        if (!created.ok) throw new ApiError('conflict', 'a skill with this name already exists');
        const { id, digest } = created.value;
        await audit(call, 'create', id, {
          name,
          scope,
          projectId,
          onByDefault,
          digest: shortHash(digest),
          origin: read.origin,
        });
        return skillView(call, created.value);
      });
    });
  });

  app.post('/skills/look', async (request, reply) => {
    const source = parse(SkillGitSource, request.body);
    const { ctx, repository } = await runInTenant(deps, request, reply, async (call) => {
      const settings = await mayAdd(call);
      requireSource(settings, 'git');
      return { ctx: call.ctx, repository: await chooseSkillRepository(call, config, settings, source) };
    });
    return lookForSkills(git, ctx, repository);
  });

  // Its own scope, because a zip file is a body here too. Nothing is stored: the person sees first what is
  // in there.
  app.register((scope, _options, done) => {
    scope.addContentTypeParser(
      ['application/zip', 'application/x-zip-compressed'],
      { parseAs: 'buffer' },
      (_request, body, parsed) => {
        parsed(null, body);
      },
    );
    scope.post(
      '/skills/read',
      { bodyLimit: FOLDER_BODY },
      tenant(async (call): Promise<FoundSkills> => {
        const settings = await mayAdd(call);
        requireSource(settings, 'upload');
        const maxBytes = settings['skill.maxBytes'].value;
        const found = findSkills(filesOf(call.request.body));
        const items = found
          .slice(0, MAX_FOUND)
          .map((entry) => readSkill(entry, ({ content }) => content, { maxBytes }));
        return { commit: null, items, truncated: found.length > MAX_FOUND };
      }),
    );
    done();
  });

  /** Whoever may add none has nothing to look for. */
  async function mayAdd(call: TenantCall): Promise<ResolvedSettings> {
    requirePermission(call, 'skill.use');
    requirePermission(call, 'skill.manage_own');
    return settingsOf(call);
  }

  // ---------------------------------------------------------------- Changing

  app.patch(
    '/skills/:skillId',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const skill = await manageableSkill(call);
      const { status, onByDefault } = parse(UpdateSkill, call.request.body);
      const disabled = status === undefined ? undefined : status === 'disabled';
      await updateSkill(trx, ctx, skill, { onByDefault, disabled, now });
      await audit(call, 'update', skill.id, {
        ...(status && { status }),
        ...(onByDefault !== undefined && { onByDefault }),
      });
      return viewAgain(call, skill.id);
    }),
  );

  app.put(
    '/skills/:skillId/content',
    { bodyLimit: CONTENT_BODY },
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const skill = await manageableSkill(call);
      const { basedOn, content } = parse(PutSkillContent, call.request.body);
      const settings = await settingsOf(call);
      requireSource(settings, 'written');
      if (basedOn !== skill.version) {
        throw new ApiError(
          'conflict',
          'somebody changed the skill meanwhile; look at the new version first',
          {
            details: { version: skill.version },
          },
        );
      }
      requireContent(settings, content);
      const origin: SkillOrigin = { kind: 'written' };
      await addSkillVersion(trx, ctx, store, skill, { content, origin, now });
      await audit(call, 'change', skill.id, { version: skill.version + 1, origin });
      return viewAgain(call, skill.id);
    }),
  );

  // Reads the repository again, where the branch or tag is now. As the caller, who may be another person
  // than the one who added it.
  app.post('/skills/:skillId/refresh', async (request, reply) => {
    const { ctx, repository, maxBytes, digest } = await runInTenant(deps, request, reply, async (call) => {
      const skill = await manageableSkill(call);
      const { origin } = skill;
      if (origin.kind !== 'git')
        throw new ApiError('conflict', 'this version did not come from a repository');
      const settings = await settingsOf(call);
      requireSource(settings, 'git');
      const { host, fullName, url, ref, path, authenticated } = origin;
      const source = SkillGitSource.parse({
        ...{ host, path, ...(ref !== null && { ref }) },
        ...(authenticated ? { fullName } : { url }),
      });
      return {
        ctx: call.ctx,
        repository: await chooseSkillRepository(call, config, settings, source),
        maxBytes: settings['skill.maxBytes'].value,
        digest: skill.digest,
      };
    });
    const read = await readRepositorySkill(git, ctx, repository, { maxBytes });
    return runInTenant(deps, request, reply, async (call) => {
      const { trx, now } = call;
      const skill = await manageableSkill(call);
      if (skill.digest !== digest) {
        throw new ApiError('conflict', 'somebody changed the skill meanwhile; look at the new version first');
      }
      const settings = await settingsOf(call);
      requireSource(settings, 'git');
      requireContent(settings, read.content);
      if (await addSkillVersion(trx, call.ctx, store, skill, { ...read, now, onlyIfChanged: true })) {
        await audit(call, 'refresh', skill.id, { version: skill.version + 1, origin: read.origin });
      }
      return viewAgain(call, skill.id);
    });
  });

  app.delete(
    '/skills/:skillId',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const skill = await manageableSkill(call);
      await removeSkill(trx, ctx, store, { id: skill.id, now });
      await audit(call, 'remove', skill.id, { name: skill.name, scope: skillScope(skill) });
      call.reply.code(204);
    }),
  );

  // ---------------------------------------------------------------- Versions

  app.get(
    '/skills/:skillId/versions',
    tenant(async (call) => {
      const { trx, ctx } = call;
      const skill = await usableSkill(call);
      const items = (await listSkillVersions(trx, ctx, skill.id)).map(
        ({ id: _id, createdAt, ...version }): SkillVersionView => ({
          ...version,
          createdAt: createdAt.toISOString(),
        }),
      );
      return { items, nextCursor: null };
    }),
  );

  app.get(
    '/skills/:skillId/versions/:version',
    tenant(async (call): Promise<SkillContent> => {
      const { version } = parse(VersionParams, call.request.params);
      const { id: skillId } = await usableSkill(call);
      const content = await getSkillContent(call.trx, call.ctx, store, { skillId, version });
      if (!content) throw notFound('version');
      return content;
    }),
  );

  // ---------------------------------------------------------------- Sessions

  const sessionSkills = async ({ trx, ctx }: TenantCall, sessionId: string) => ({
    items: (await listSessionSkills(trx, ctx, sessionId)).map(sessionSkillView),
    nextCursor: null,
  });

  app.get(
    '/sessions/:sessionId/skills',
    tenant(async (call) => sessionSkills(call, (await readableSession(call, sessionIdOf(call.request))).id)),
  );

  // The agent has the new set from its next turn on.
  app.put(
    '/sessions/:sessionId/skills',
    tenant(async (call) => {
      const session = await writableSession(call, sessionIdOf(call.request), 'skill.use');
      const { skillIds } = parse(PutSessionSkills, call.request.body);
      await grantSkills(call, await settingsOf(call), session, skillIds);
      return sessionSkills(call, session.id);
    }),
  );
}

/** One the caller may use. Another user's personal skill looks like one that does not exist. */
async function usableSkill(call: TenantCall, lock = false): Promise<Skill> {
  requirePermission(call, 'skill.use');
  const { skillId } = parse(SkillParams, call.request.params);
  const skill = await (lock ? lockSkill : getSkill)(call.trx, call.ctx, skillId);
  if (!skill || !canSeeSkill(call.ctx, skill)) throw notFound('skill');
  return skill;
}

/** One the caller may change, locked until the transaction ends. */
async function manageableSkill(call: TenantCall): Promise<Skill> {
  const skill = await usableSkill(call, true);
  if (!canManageSkill(call.ctx, skill)) {
    const permission = skill.ownerUserId === null ? 'skill.manage_shared' : 'skill.manage_own';
    requirePermission(call, permission, { type: 'skill', id: skill.id });
  }
  return skill;
}

const SOURCES: Record<SkillSourceKind, string> = {
  written: 'skills cannot be written here',
  upload: 'skills cannot be uploaded here',
  git: 'skills cannot be imported from repositories here',
};
function requireSource(settings: ResolvedSettings, kind: SkillSourceKind): void {
  const rule = settings['skill.allowedSources'];
  if (rule.value.includes(kind)) return;
  throw refusedBy('not_allowed_by_policy', SOURCES[kind], 'skill.allowedSources', rule);
}

function requireContent(settings: ResolvedSettings, content: SkillContent): void {
  const problem = skillProblem(content, settings['skill.maxBytes'].value);
  if (problem !== null) throw new ApiError('validation_failed', problem);
}

interface UploadedFile {
  path: string;
  executable: boolean;
  content: Uint8Array;
}
/** The files of a zip file, or of a folder that the browser read. */
function filesOf(body: unknown): UploadedFile[] {
  if (Buffer.isBuffer(body)) {
    try {
      return readZip(body, { maxEntries: FOLDER_FILES * 4, maxBytes: MAX_SKILL_BYTES * 4 });
    } catch (error) {
      if (error instanceof ZipError) throw new ApiError('validation_failed', error.message);
      throw error;
    }
  }
  return parse(ReadSkillFolder, body).files.map(({ content, ...file }) => ({
    ...file,
    content: Buffer.from(content, 'base64'),
  }));
}

/** Names what changed, and never the content. */
async function audit(
  { trx, ctx, now }: TenantCall,
  what: 'create' | 'update' | 'change' | 'refresh' | 'remove',
  id: string,
  detail: Record<string, unknown>,
): Promise<void> {
  const action = `skill.${what}` as const;
  await appendUserAction(trx, { ...ctx, action, target: { type: 'skill', id }, detail }, now);
}
