import { createHash } from 'node:crypto';
import type { PluginContents, PluginPackage } from '@yoke/contracts';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPluginVersion,
  createPlugin,
  databasePluginStore as store,
  getPlugin,
  getPluginPackage,
  giveTurnPlugins,
  listPlugins,
  listPluginVersions,
  listSessionPlugins,
  lockPlugin,
  type NewPlugin,
  type Plugin,
  removePlugin,
  revokePersonalAccess,
  setSessionPlugins,
  type Trx,
  turnHasPlugin,
  updatePlugin,
  withTenant,
} from './index.ts';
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
const content = (instructions = 'Do it.'): PluginPackage => ({
  ...{ name: 'from-its-manifest', skills: [], agents: [], hooks: [], servers: [] },
  commands: [{ name: 'go', description: '', argumentHint: '', instructions }],
  files: [{ path: 'a.sh', executable: true, content: Buffer.from('echo').toString('base64') }],
});
const contents: PluginContents = {
  ...{ description: 'Synthetic', version: null, skills: [], agents: [], hooks: [], servers: [] },
  ...{ commands: [{ name: 'go', description: '', argumentHint: '' }], remoteServers: [], scripts: [] },
  ...{ notes: [], runs: null },
};
const origin = { kind: 'upload' } as const;
async function made(name: string, rest: Partial<NewPlugin> = {}, tenant = acme): Promise<Plugin> {
  const created = await withTenant(db.app, tenant, (trx) =>
    createPlugin(trx, tenant, store, {
      ...{ ownerUserId: null, projectId: null, onByDefault: false, now },
      ...{ name, package: content(), contents, origin, ...rest },
    }),
  );
  if (!created.ok) throw new Error(created.error);
  return created.value;
}

describe('plugins', () => {
  it('have versions, of which the last is the current one', async () => {
    const plugin = await made('versions');
    await inAcme(async (trx) => {
      const locked = await lockPlugin(trx, acme, plugin.id);
      if (!locked) throw new Error('no plugin');
      const next = (text: string) =>
        addPluginVersion(trx, acme, store, locked, {
          ...{ package: content(text), contents, origin, now, onlyIfChanged: true },
        });
      expect(await next('Do it.')).toBe(false);
      expect(await next('Do more.')).toBe(true);
      const current = await getPlugin(trx, acme, plugin.id);
      if (!current) throw new Error('no plugin');
      expect(current).toMatchObject({ version: 2, contents, fileCount: 1, bytes: 4 });
      expect(await listPluginVersions(trx, acme, plugin.id)).toMatchObject([{ version: 2 }, { version: 1 }]);
      const first = await getPluginPackage(trx, acme, store, { pluginId: plugin.id, version: 1 });
      // It has the name that it was given here.
      expect(first).toEqual({ ...content(), name: 'versions' });

      const whole = await store.read(trx, acme, current.versionId);
      if (!whole) throw new Error('no content');
      expect(whole).toHaveLength(current.packageBytes);
      expect(createHash('sha256').update(whole).digest('hex')).toBe(current.digest);
      const part = await store.read(trx, acme, current.versionId, { offset: 5, length: 10 });
      expect(part).toEqual(whole.subarray(5, 15));
    });
  });

  it('have a name once in each scope', async () => {
    await made('same');
    await made('same', { ownerUserId: acme.userId });
    await expect(made('same')).rejects.toThrow('name_taken');
    await expect(made('same', { ownerUserId: acme.userId })).rejects.toThrow('name_taken');
  });

  it('are never another organization’s', async () => {
    const theirs = await made('secret', {}, globex);
    await inAcme(async (trx) => {
      expect(await getPlugin(trx, acme, theirs.id)).toBeUndefined();
      expect((await listPlugins(trx, acme)).map(({ name }) => name)).not.toContain('secret');
      expect(await store.read(trx, acme, theirs.versionId)).toBeUndefined();
    });
    const { sessionId } = await createTestSession(db.app, acme, now);
    const grant = inAcme((trx) => setSessionPlugins(trx, acme, { sessionId, plugins: [theirs], now }));
    await expect(grant).rejects.toThrow(/foreign key/);
  });

  it('belong to sessions, and a turn has the versions it was given', async () => {
    const { sessionId, turnId } = await createTestSession(db.app, acme, now);
    const [one, two] = [await made('one'), await made('two')];
    await inAcme(async (trx) => {
      const set = (plugins: Plugin[]) => setSessionPlugins(trx, acme, { sessionId, plugins, now });
      expect(await set([one, two])).toEqual({ granted: [one.id, two.id], revoked: [] });
      expect(await set([two])).toEqual({ granted: [], revoked: [one.id] });
      const plugins = await listSessionPlugins(trx, acme, sessionId);
      expect(plugins.map(({ name }) => name)).toEqual(['two']);
      const has = (versionId: string) => turnHasPlugin(trx, acme, { sessionId, turnId, versionId });
      expect(await has(two.versionId)).toBe(false);
      for (let times = 0; times < 2; times++) {
        expect(await giveTurnPlugins(trx, acme, { sessionId, turnId, plugins })).toEqual([
          { id: two.versionId, name: 'two', digest: two.digest, bytes: two.packageBytes },
        ]);
      }
      expect([await has(two.versionId), await has(one.versionId)]).toEqual([true, false]);
    });
  });

  it('can be disabled, and go with their content when removed', async () => {
    const [plugin, shared] = [await made('going', { ownerUserId: acme.userId }), await made('shared-going')];
    const { sessionId } = await createTestSession(db.app, acme, now);
    await inAcme(async (trx) => {
      await updatePlugin(trx, acme, plugin, { disabled: true, now });
      expect(await getPlugin(trx, acme, plugin.id)).toMatchObject({ disabledAt: now });
      await setSessionPlugins(trx, acme, { sessionId, plugins: [plugin, shared], now });
      await removePlugin(trx, acme, store, { id: shared.id, now });
      expect((await listSessionPlugins(trx, acme, sessionId)).map(({ name }) => name)).toEqual(['going']);
      // What happens when its owner leaves.
      await revokePersonalAccess(trx, acme, { userId: acme.userId, now });
      for (const { id, versionId } of [plugin, shared]) {
        expect(await getPlugin(trx, acme, id)).toBeUndefined();
        expect(await store.read(trx, acme, versionId)).toBeUndefined();
      }
      expect(await listSessionPlugins(trx, acme, sessionId)).toEqual([]);
    });
    const { rows } = await sql`select 1 from plugin_versions where plugin_id = ${plugin.id}`.execute(
      db.owner,
    );
    expect(rows).toHaveLength(1);
  });
});
