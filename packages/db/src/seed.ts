import type { Role } from '@yoke/contracts';
import { SKILL_TEMPLATES } from '@yoke/domain';
import type { Db } from './client.ts';
import { createSkill, databaseSkillStore } from './repositories/skills.ts';
import { setTenant, type Trx } from './tenancy.ts';
import { newId, toJson } from './values.ts';

const ISSUER = 'http://127.0.0.1:5556/dex';

/** Dex's `sub` claim: base64url of a protobuf message holding the user ID and the connector name. */
export function dexSubject(userId: string, connector = 'local'): string {
  const field = (tag: number, text: string) => [tag, Buffer.byteLength(text), ...Buffer.from(text)];
  return Buffer.from([...field(0x0a, userId), ...field(0x12, connector)]).toString('base64url');
}

/** The static users in deploy/dex/config.yaml, with the same IDs. */
const USERS = [
  { id: '00000000-0000-4000-8000-000000000001', email: 'admin@example.test', name: 'admin' },
  { id: '00000000-0000-4000-8000-000000000002', email: 'member@example.test', name: 'member' },
  { id: '00000000-0000-4000-8000-000000000003', email: 'viewer@example.test', name: 'viewer' },
  { id: '00000000-0000-4000-8000-000000000004', email: 'member2@example.test', name: 'member2' },
] as const;
type Email = (typeof USERS)[number]['email'];

const ORGANIZATIONS: { id: string; slug: string; name: string; members: Partial<Record<Email, Role>> }[] = [
  {
    id: '00000000-0000-4000-8000-0000000000a1',
    slug: 'acme',
    name: 'Acme',
    members: {
      'admin@example.test': 'admin',
      'member@example.test': 'member',
      'member2@example.test': 'member',
      'viewer@example.test': 'viewer',
    },
  },
  {
    id: '00000000-0000-4000-8000-0000000000b1',
    slug: 'globex',
    name: 'Globex',
    members: { 'admin@example.test': 'viewer' },
  },
];

/** Loads development data. Adds what is missing and changes nothing else, so it is safe to repeat. */
export async function seed(db: Db): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const userIds = new Map<string, string>();
    for (const user of USERS) userIds.set(user.email, await seedUser(trx, user));

    for (const { id, slug, name, members } of ORGANIZATIONS) {
      await setTenant(trx, { organizationId: id });
      await trx
        .insertInto('organizations')
        .values({ id, slug, name })
        .onConflict((conflict) => conflict.column('id').doNothing())
        .execute();
      for (const [email, role] of Object.entries(members)) {
        const userId = userIds.get(email);
        if (userId === undefined) throw new Error(`no seed user ${email}`);
        await trx
          .insertInto('memberships')
          .values({ id: newId(), organization_id: id, user_id: userId, role })
          .onConflict((conflict) => conflict.columns(['organization_id', 'user_id']).doNothing())
          .execute();
      }
      await trx
        .insertInto('projects')
        .values({ id: newId(), organization_id: id, slug: 'default', name: 'Default project' })
        .onConflict((conflict) => conflict.columns(['organization_id', 'slug']).doNothing())
        .execute();
      await seedLocalProvider(trx, id);
      // Only here, so that the other organization shows how it looks without any.
      if (slug === 'acme') await seedSkills(trx, id, userIds.get('admin@example.test') ?? '');
    }
  });
}

async function seedUser(trx: Trx, user: (typeof USERS)[number]): Promise<string> {
  await trx
    .insertInto('users')
    .values({ id: user.id, email: user.email, display_name: user.name })
    .onConflict((conflict) => conflict.column('email').doNothing())
    .execute();
  // Someone may have signed in, and so created the user, before the seed ran.
  const { id } = await trx
    .selectFrom('users')
    .select('id')
    .where('email', '=', user.email)
    .executeTakeFirstOrThrow();
  await trx
    .insertInto('identities')
    .values({ id: newId(), user_id: id, issuer: ISSUER, subject: dexSubject(user.id) })
    .onConflict((conflict) => conflict.columns(['issuer', 'subject']).doNothing())
    .execute();
  return id;
}

/** The templates as skills of the organization. One that somebody removed stays away. */
async function seedSkills(trx: Trx, organizationId: string, userId: string): Promise<void> {
  const present = await trx
    .selectFrom('skills')
    .select('name')
    .where('organization_id', '=', organizationId)
    .where('owner_user_id', 'is', null)
    .where('project_id', 'is', null)
    .execute();
  const names = new Set(present.map(({ name }) => name));
  for (const { name, content } of SKILL_TEMPLATES) {
    if (names.has(name)) continue;
    const ctx = { organizationId, userId, role: 'admin' as const };
    await createSkill(trx, ctx, databaseSkillStore, {
      ...{ ownerUserId: null, projectId: null, onByDefault: false },
      ...{ name, content, origin: { kind: 'written' }, now: new Date() },
    });
  }
}

async function seedLocalProvider(trx: Trx, organizationId: string): Promise<void> {
  const profile = await trx
    .insertInto('provider_profiles')
    .values({ id: newId(), organization_id: organizationId, kind: 'local', name: 'local' })
    .onConflict((conflict) => conflict.columns(['organization_id', 'name']).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (!profile) return;
  await trx
    .insertInto('provider_profile_versions')
    .values({
      id: newId(),
      organization_id: organizationId,
      profile_id: profile.id,
      version: 1,
      config: toJson({}),
      problems: toJson([]),
      validated_at: new Date(),
      checked_at: new Date(),
      // The shape of ComputeCapabilities in docs/architecture/components.md.
      capabilities: toJson({
        isolation: 'process',
        pause: 'none',
        maxLifetimeSeconds: null,
        egressPolicy: false,
        nestedContainers: false,
        privateNetworks: false,
        desktop: false,
        idempotency: 'key',
        maxCpu: 1,
        maxMemoryMib: 1024,
      }),
    })
    .execute();
}
