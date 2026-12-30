import { afterEach, beforeEach, expect, it } from 'vitest';
import { type Installation, prepareInstallation } from './installation.ts';
import { findOrCreateUser, listUserOrganizations } from './repositories/index.ts';
import { dexSubject } from './seed.ts';
import { createMigratedDatabase, type MigratedDatabase } from './testing.ts';

const installation: Installation = {
  issuer: 'https://one.example.test/dex',
  adminId: '00000000-0000-4000-8000-0000000000f1',
  adminEmail: 'admin@example.test',
  organization: { slug: 'main', name: 'main' },
};
let db: MigratedDatabase;
beforeEach(async () => {
  db = await createMigratedDatabase();
});
afterEach(() => db.drop());

const signIn = ({ issuer, adminId, adminEmail }: Installation) =>
  findOrCreateUser(db.app, {
    issuer,
    subject: dexSubject(adminId),
    email: adminEmail,
    displayName: 'x',
    emailVerified: true,
  });

it('lets the administrator of Dex sign in as the owner of the only organization', async () => {
  expect(await prepareInstallation(db.owner, installation)).toBe(true);
  const user = await signIn(installation);
  expect(user).toMatchObject({ ok: true, value: { id: installation.adminId } });
  expect(await listUserOrganizations(db.app, installation.adminId)).toMatchObject([
    { slug: 'main', role: 'owner' },
  ]);
  expect(await db.owner.selectFrom('projects').select('slug').execute()).toEqual([{ slug: 'default' }]);
  expect(await db.owner.selectFrom('provider_profiles').select('id').execute()).toEqual([]);
});

it('follows a new address and email, and changes nothing else when repeated', async () => {
  await prepareInstallation(db.owner, installation);
  await db.owner.updateTable('memberships').set({ role: 'member' }).execute();
  const moved = {
    ...installation,
    issuer: 'https://two.example.test/dex',
    adminEmail: 'other@example.test',
    organization: { slug: 'second', name: 'second' },
  };
  expect(await prepareInstallation(db.owner, moved)).toBe(false);
  expect(await signIn(moved)).toMatchObject({
    ok: true,
    value: { id: installation.adminId, email: 'other@example.test' },
  });
  expect(await listUserOrganizations(db.app, installation.adminId)).toMatchObject([
    { slug: 'main', role: 'member' },
  ]);
});
