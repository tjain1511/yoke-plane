import { type RuntimeFrame, SKILL_CHUNK_BYTES, type SkillResult } from '@yoke/contracts';
import { getMachine, getTurn, type RuntimeBinding, turnHasSkill, withTenant } from '@yoke/db';
import { isLiveMachine, isTurnActive } from '@yoke/domain';
import type { RuntimeDeps } from './connection.ts';

type Asked = Pick<Extract<RuntimeFrame, { type: 'skill.request' }>, 'turnId' | 'skillVersionId' | 'offset'>;

/**
 * A part of a skill, for a machine that was given the turn that has it. No other skill can be read from
 * there, and no other version.
 */
export async function answerSkillRequest(
  { db, skills: store }: Pick<RuntimeDeps, 'db' | 'skills'>,
  binding: RuntimeBinding,
  { turnId, skillVersionId: versionId, offset }: Asked,
): Promise<SkillResult['result']> {
  return withTenant(db, binding, async (trx) => {
    const { sessionId, generation } = binding;
    const machine = await getMachine(trx, binding, binding.machineId);
    const turn = await getTurn(trx, binding, turnId);
    const isGiven =
      turn?.sessionId === sessionId && turn.generation === generation && isTurnActive(turn.status);
    if (!isGiven || !machine || !isLiveMachine(machine.status)) {
      return { ok: false, error: 'the turn does not run on this machine' };
    }
    if (!(await turnHasSkill(trx, binding, { sessionId, turnId, versionId }))) {
      return { ok: false, error: 'the turn has no such skill' };
    }
    const part = await store.read(trx, binding, versionId, { offset, length: SKILL_CHUNK_BYTES });
    if (!part || part.length === 0) return { ok: false, error: 'the skill is gone' };
    const data = Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString('base64');
    return { ok: true, data };
  });
}
