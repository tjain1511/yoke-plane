import { MAX_SESSION_SKILLS, type SessionSkillView, type SkillView, type TurnSkill } from '@yoke/contracts';
import {
  getSession,
  giveTurnSkills,
  type GrantedSkill,
  listSessionSkills,
  listSkills,
  type RuntimeBinding,
  setSessionSkills,
  type Skill,
  type Trx,
} from '@yoke/db';
import {
  canManageSkill,
  canSeeSkill,
  repeatedSkillName,
  type Resolved,
  type ResolvedSettings,
  skillFits,
  skillScope,
  type Availability,
} from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import { packagesForTurn, together } from './availability.ts';
import { ApiError, notFound } from './http/errors.ts';
import { type Action, requirePermission } from './http/tenant.ts';
import { refusedBy } from './settings.ts';

export const personalSkillRefused = (setting: Resolved): ApiError =>
  refusedBy('not_allowed_by_policy', 'personal skills are turned off here', 'skill.allowPersonal', setting);

export const skillView = ({ ctx }: Pick<Action, 'ctx'>, skill: Skill): SkillView => ({
  id: skill.id,
  name: skill.name,
  description: skill.description,
  whenToUse: skill.whenToUse,
  scope: skillScope(skill),
  projectId: skill.projectId,
  status: skill.disabledAt ? 'disabled' : 'active',
  onByDefault: skill.onByDefault,
  version: skill.version,
  origin: skill.origin,
  fileCount: skill.fileCount,
  bytes: skill.bytes,
  manageable: canManageSkill(ctx, skill),
  createdAt: skill.createdAt.toISOString(),
  updatedAt: skill.updatedAt.toISOString(),
});

export const sessionSkillView = (skill: GrantedSkill): SessionSkillView => ({
  id: skill.id,
  name: skill.name,
  description: skill.description,
  scope: skillScope(skill),
  status: skill.disabledAt ? 'disabled' : 'active',
  version: skill.version,
  grantedAt: skill.grantedAt.toISOString(),
});

interface SessionOf {
  id: string;
  ownerUserId: string;
  projectId: string;
}

/**
 * Gives a session exactly these skills. The caller owns the session, whose row is locked or new. Another
 * user's personal skill looks like none, and so does one of another project.
 */
export async function grantSkills(
  call: Action,
  settings: ResolvedSettings,
  session: SessionOf,
  skillIds: readonly string[],
): Promise<void> {
  const { trx, ctx } = call;
  requirePermission(call, 'skill.use', { type: 'session', id: session.id });
  const usable = new Map((await listSkills(trx, ctx)).map((skill) => [skill.id, skill]));
  const kept = new Set((await listSessionSkills(trx, ctx, session.id)).map(({ id }) => id));
  const personal = settings['skill.allowPersonal'];
  const skills = skillIds.map((id) => {
    const skill = usable.get(id);
    if (!skill || !canSeeSkill(ctx, skill) || !skillFits(skill, session)) throw notFound('skill');
    if (skill.disabledAt && !kept.has(id)) {
      throw new ApiError('not_allowed_by_policy', `the skill "${skill.name}" is disabled`);
    }
    if (skill.ownerUserId !== null && !personal.value && !kept.has(id)) throw personalSkillRefused(personal);
    return skill;
  });
  const twice = repeatedSkillName(skills);
  if (twice !== undefined) {
    throw new ApiError('conflict', `a session cannot have two skills with the name "${twice}"`);
  }
  await setAndAudit(call, session, skills);
}

/**
 * Gives a new session what is on by default. Of two with one name the more specific one is taken: the
 * person's own, then the project's. Nobody chose these, so what does not fit is left out.
 */
export async function grantDefaultSkills(
  call: Action,
  settings: ResolvedSettings,
  session: SessionOf,
): Promise<void> {
  const { trx, ctx } = call;
  const byName = new Map<string, Skill>();
  const specific = { personal: 2, project: 1, organization: 0 };
  for (const skill of await listSkills(trx, ctx, { projectId: session.projectId })) {
    if (!skill.onByDefault || skill.disabledAt || !canSeeSkill(ctx, skill)) continue;
    if (skill.ownerUserId !== null && !settings['skill.allowPersonal'].value) continue;
    const other = byName.get(skill.name);
    if (!other || specific[skillScope(skill)] > specific[skillScope(other)]) byName.set(skill.name, skill);
  }
  await setAndAudit(call, session, [...byName.values()].slice(0, MAX_SESSION_SKILLS));
}

async function setAndAudit(
  { trx, ctx, now }: Action,
  { id: sessionId }: SessionOf,
  skills: readonly Skill[],
): Promise<void> {
  const { granted, revoked } = await setSessionSkills(trx, ctx, { sessionId, skills, now });
  if (granted.length + revoked.length === 0) return;
  await appendUserAction(
    trx,
    {
      ...ctx,
      action: 'session.skills',
      target: { type: 'session', id: sessionId },
      detail: { granted, revoked },
    },
    now,
  );
}

/**
 * The skills that a turn gets: those of its session as they are now, without what was disabled or is not
 * allowed any more, which `found` names.
 */
export async function skillsForTurn(
  trx: Trx,
  binding: RuntimeBinding,
  settings: ResolvedSettings,
  { sessionId, turnId }: { sessionId: string; turnId: string },
): Promise<{ skills: TurnSkill[]; found: Required<Availability> }> {
  const session = await getSession(trx, binding, sessionId);
  if (!session) return { skills: [], found: together() };
  const held = await listSessionSkills(trx, binding, sessionId);
  const skills = held.filter(
    (skill) =>
      !skill.disabledAt &&
      skillFits(skill, session) &&
      (skill.ownerUserId === null || settings['skill.allowPersonal'].value),
  );
  const refused = held.filter((skill) => !skills.includes(skill));
  const found = await packagesForTurn(trx, binding, 'skill', { sessionId, given: skills, refused });
  return { skills: await giveTurnSkills(trx, binding, { sessionId, turnId, skills }), found };
}
