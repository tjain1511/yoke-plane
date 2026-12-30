import { createHash } from 'node:crypto';
import { SKILL_TEMPLATES } from '@yoke/domain';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addSkillVersion,
  createSkill,
  databaseSkillStore as store,
  getSkill,
  getSkillContent,
  giveTurnSkills,
  listSessionSkills,
  listSkills,
  listSkillVersions,
  lockSkill,
  type NewSkill,
  removeSkill,
  revokePersonalAccess,
  setSessionSkills,
  type Trx,
  turnHasSkill,
  updateSkill,
  withTenant,
} from './index.ts';
import { seed } from './seed.ts';
import { createMigratedDatabase, createTestSession, loadTenants, type MigratedDatabase } from './testing.ts';
import type { TestTenant } from './testing.ts';

let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
const now = new Date();
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
});
afterAll(() => db.drop());

const inAcme = <T>(work: (trx: Trx) => Promise<T>) => withTenant(db.app, acme, work);
const content = (instructions = 'Do it.') => ({
  description: 'Does it',
  whenToUse: '',
  instructions,
  files: [{ path: 'a.sh', executable: true, content: Buffer.from('echo').toString('base64') }],
});
const add = async (name: string, rest: Partial<NewSkill> = {}, tenant = acme) => {
  const created = await withTenant(db.app, tenant, (trx) =>
    createSkill(trx, tenant, store, {
      ...{ ownerUserId: null, projectId: null, onByDefault: false, now },
      ...{ name, content: content(), origin: { kind: 'written' }, ...rest },
    }),
  );
  return created;
};
const made = async (...args: Parameters<typeof add>) => {
  const created = await add(...args);
  if (!created.ok) throw new Error(created.error);
  return created.value;
};

describe('skills', () => {
  it('come with the development data, and stay away once removed', async () => {
    const names = async () =>
      (await inAcme((trx) => listSkills(trx, acme))).map(({ name }) => name).filter((name) => name !== 'x');
    const templates = SKILL_TEMPLATES.map(({ name }) => name).sort();
    expect(await names()).toEqual(templates);
    const [first] = await inAcme((trx) => listSkills(trx, acme));
    if (!first) throw new Error('no skill');
    await inAcme((trx) => removeSkill(trx, acme, store, { id: first.id, now }));
    await seed(db.owner);
    expect(await names()).toEqual(templates.slice(1));
  });

  it('keep every version, and the digest of what machines get', async () => {
    const skill = await made('versions');
    await inAcme(async (trx) => {
      const locked = await lockSkill(trx, acme, skill.id);
      if (!locked) throw new Error('gone');
      await addSkillVersion(trx, acme, store, locked, {
        ...{ content: content('Do it better.'), origin: { kind: 'upload' }, now },
      });
    });
    await inAcme(async (trx) => {
      const current = await getSkill(trx, acme, skill.id);
      expect(current).toMatchObject({ version: 2, origin: { kind: 'upload' }, fileCount: 1 });
      const bytes = await store.read(trx, acme, current?.versionId ?? '');
      expect(
        createHash('sha256')
          .update(bytes ?? '')
          .digest('hex'),
      ).toBe(current?.digest);
      expect(bytes?.length).toBe(current?.packageBytes);
      const part = await store.read(trx, acme, current?.versionId ?? '', { offset: 2, length: 4 });
      expect(Buffer.from(part ?? '')).toEqual(Buffer.from(bytes ?? '').subarray(2, 6));
      const versions = await listSkillVersions(trx, acme, skill.id);
      expect(versions.map(({ version }) => version)).toEqual([2, 1]);
      expect(await getSkillContent(trx, acme, store, { skillId: skill.id, version: 1 })).toEqual(content());
      expect(await getSkillContent(trx, acme, store, { skillId: skill.id, version: 3 })).toBeUndefined();
    });
  });

  it('have a name of their own in each scope', async () => {
    await made('same');
    expect(await add('same')).toEqual({ ok: false, error: 'name_taken' });
    await made('same', { ownerUserId: acme.userId });
    await made('same', { projectId: acme.projectId });
    expect(await add('same', { projectId: acme.projectId })).toEqual({ ok: false, error: 'name_taken' });
    await made('same', {}, globex);
  });

  it('are listed for those who can use them', async () => {
    const other = await db.owner
      .selectFrom('users')
      .select('id')
      .where('email', '=', 'member2@example.test')
      .executeTakeFirstOrThrow();
    await made('theirs', { ownerUserId: other.id });
    await made('mine', { ownerUserId: acme.userId });
    await made('of-project', { projectId: acme.projectId });
    const names = async (projectId?: string) =>
      (await inAcme((trx) => listSkills(trx, acme, { projectId }))).map(({ name }) => name);
    expect(await names()).toEqual(expect.arrayContaining(['mine', 'of-project']));
    expect(await names()).not.toContain('theirs');
    expect(await names(globex.projectId)).not.toContain('of-project');
  });

  it('are never another organization’s', async () => {
    const theirs = await made('secret', {}, globex);
    await inAcme(async (trx) => {
      expect(await getSkill(trx, acme, theirs.id)).toBeUndefined();
      expect(await store.read(trx, acme, theirs.versionId)).toBeUndefined();
      expect(await getSkillContent(trx, acme, store, { skillId: theirs.id, version: 1 })).toBeUndefined();
    });
    const { sessionId } = await createTestSession(db.app, acme, now);
    const grant = inAcme((trx) => setSessionSkills(trx, acme, { sessionId, skills: [theirs], now }));
    await expect(grant).rejects.toThrow(/foreign key/);
  });

  it('belong to sessions, and a turn has the versions it was given', async () => {
    const { sessionId, turnId } = await createTestSession(db.app, acme, now);
    const [one, two] = [await made('one'), await made('two')];
    await inAcme(async (trx) => {
      const set = (skills: { id: string; name: string }[]) =>
        setSessionSkills(trx, acme, { sessionId, skills, now });
      expect(await set([one, two])).toEqual({ granted: [one.id, two.id], revoked: [] });
      expect(await set([two])).toEqual({ granted: [], revoked: [one.id] });
      const skills = await listSessionSkills(trx, acme, sessionId);
      expect(skills.map(({ name }) => name)).toEqual(['two']);
      const has = (versionId: string) => turnHasSkill(trx, acme, { sessionId, turnId, versionId });
      expect(await has(two.versionId)).toBe(false);
      for (let times = 0; times < 2; times++) {
        expect(await giveTurnSkills(trx, acme, { sessionId, turnId, skills })).toEqual([
          { id: two.versionId, name: 'two', digest: two.digest, bytes: two.packageBytes },
        ]);
      }
      expect([await has(two.versionId), await has(one.versionId)]).toEqual([true, false]);
    });
  });

  it('refuse two of one name in a session', async () => {
    const { sessionId } = await createTestSession(db.app, acme, now);
    const skills = [await made('twin'), await made('twin', { ownerUserId: acme.userId })];
    await expect(inAcme((trx) => setSessionSkills(trx, acme, { sessionId, skills, now }))).rejects.toThrow(
      /duplicate key/,
    );
  });

  it('can be disabled, and go with their content when removed', async () => {
    const skill = await made('going', { ownerUserId: acme.userId });
    const { sessionId } = await createTestSession(db.app, acme, now);
    await inAcme(async (trx) => {
      await updateSkill(trx, acme, skill, { disabled: true, now });
      expect(await getSkill(trx, acme, skill.id)).toMatchObject({ disabledAt: now });
      await setSessionSkills(trx, acme, { sessionId, skills: [skill], now });
      // What happens when its owner leaves.
      await revokePersonalAccess(trx, acme, { userId: acme.userId, now });
      expect(await getSkill(trx, acme, skill.id)).toBeUndefined();
      expect(await listSessionSkills(trx, acme, sessionId)).toEqual([]);
      expect(await store.read(trx, acme, skill.versionId)).toBeUndefined();
    });
    const { rows } = await sql`select 1 from skill_versions where skill_id = ${skill.id}`.execute(db.owner);
    expect(rows).toHaveLength(1);
  });
});
