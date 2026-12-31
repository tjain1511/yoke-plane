import { type RuntimeFrame, SKILL_CHUNK_BYTES, type SkillResult } from '@yoke/contracts';
import {
  getMachine,
  getTurn,
  type RuntimeBinding,
  type SkillStore,
  turnHasPlugin,
  turnHasSkill,
  withTenant,
} from '@yoke/db';
import { isLiveMachine, isTurnActive } from '@yoke/domain';
import type { RuntimeDeps } from './connection.ts';

type Frame<Type> = Extract<RuntimeFrame, { type: Type }>;
type Asked = Pick<Frame<'skill.request'>, 'turnId' | 'skillVersionId' | 'offset'>;
type AskedPlugin = Pick<Frame<'plugin.request'>, 'turnId' | 'pluginVersionId' | 'offset'>;

/**
 * A part of a skill, for a machine that was given the turn that has it. No other skill can be read from
 * there, and no other version.
 */
export const answerSkillRequest = (
  { db, skills }: Pick<RuntimeDeps, 'db' | 'skills'>,
  binding: RuntimeBinding,
  { turnId, skillVersionId: versionId, offset }: Asked,
): Promise<SkillResult['result']> =>
  answer(db, binding, { turnId, versionId, offset, what: 'skill', store: skills, has: turnHasSkill });

/** The same for a plugin. */
export const answerPluginRequest = (
  { db, plugins }: Pick<RuntimeDeps, 'db' | 'plugins'>,
  binding: RuntimeBinding,
  { turnId, pluginVersionId: versionId, offset }: AskedPlugin,
): Promise<SkillResult['result']> =>
  answer(db, binding, { turnId, versionId, offset, what: 'plugin', store: plugins, has: turnHasPlugin });

function answer(
  db: RuntimeDeps['db'],
  binding: RuntimeBinding,
  asked: {
    turnId: string;
    versionId: string;
    offset: number;
    what: 'skill' | 'plugin';
    store: SkillStore;
    has: typeof turnHasSkill;
  },
): Promise<SkillResult['result']> {
  const { turnId, versionId, offset, what, store, has } = asked;
  return withTenant(db, binding, async (trx) => {
    const { sessionId, generation } = binding;
    const machine = await getMachine(trx, binding, binding.machineId);
    const turn = await getTurn(trx, binding, turnId);
    const isGiven =
      turn?.sessionId === sessionId && turn.generation === generation && isTurnActive(turn.status);
    if (!isGiven || !machine || !isLiveMachine(machine.status)) {
      return { ok: false, error: 'the turn does not run on this machine' };
    }
    if (!(await has(trx, binding, { sessionId, turnId, versionId }))) {
      return { ok: false, error: `the turn has no such ${what}` };
    }
    const part = await store.read(trx, binding, versionId, { offset, length: SKILL_CHUNK_BYTES });
    if (!part || part.length === 0) return { ok: false, error: `the ${what} is gone` };
    const data = Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString('base64');
    return { ok: true, data };
  });
}
