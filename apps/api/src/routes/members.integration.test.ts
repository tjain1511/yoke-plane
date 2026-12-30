import type { HarnessAccountView, Invitation, Me, Member, Role, Session } from '@yoke/contracts';
import { Invitation as InvitationSchema, Member as MemberSchema } from '@yoke/contracts';
import type { Page } from '@yoke/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Email, startTestApi, type TestApi, TestBrowser, until } from '../testing/api.ts';
import { TestEventSource } from '../testing/event-source.ts';
import { TestIdp } from '../testing/idp.ts';
import { bootMachine } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const ISSUER = 'http://127.0.0.1:5556/dex';
const NEWCOMER = { subject: 'newcomer', email: 'newcomer@example.test', name: 'Newcomer' };

let api: TestApi;
let idp: TestIdp;
let admin: TestBrowser;
let member: TestBrowser;
beforeAll(async () => {
  idp = await TestIdp.start(ISSUER, NEWCOMER);
  api = await startTestApi({ env: { OIDC_INTERNAL_URL: idp.url } });
  idp.now = () => api.clock.now();
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
});
afterAll(async () => {
  await api.close();
  await idp.close();
});

const idOf = async (email: string) =>
  (await api.db.owner.selectFrom('users').select('id').where('email', '=', email).executeTakeFirstOrThrow())
    .id;
const setRole = async (email: Email, role: Role) => {
  await api.db.owner
    .updateTable('memberships')
    .set({ role })
    .where('user_id', '=', await idOf(email))
    .where('organization_id', '=', api.acme.organizationId)
    .execute();
};
const members = async (browser = admin) => (await browser.get<Page<Member>>(`${ORG}/members`)).body.items;
const patch = async (browser: TestBrowser, email: string, role: Role) =>
  browser.call('PATCH', `${ORG}/members/${await idOf(email)}`, { role });
const remove = async (browser: TestBrowser, email: string) =>
  browser.call('DELETE', `${ORG}/members/${await idOf(email)}`);

describe('members', () => {
  it('are listed for everybody in the organization', async () => {
    const list = await members(member);
    for (const item of list) expect(MemberSchema.parse(item)).toEqual(item);
    expect(list.map(({ user, role }) => [user.email, role]).sort()).toEqual([
      ['admin@example.test', 'admin'],
      ['member2@example.test', 'member'],
      ['member@example.test', 'member'],
      ['viewer@example.test', 'viewer'],
    ]);
    expect((await member.get('/api/v1/orgs/globex/members')).status).toBe(404);
  });

  it('get another role from admins only, at once', async () => {
    expect((await patch(member, 'viewer@example.test', 'member')).status).toBe(403);
    const viewer = await api.browser('viewer@example.test');
    const session = { projectId: api.acme.projectId, harness: 'fake' };
    expect((await viewer.post(`${ORG}/sessions`, session)).status).toBe(403);
    expect((await patch(admin, 'viewer@example.test', 'member')).body).toMatchObject({ role: 'member' });
    expect((await viewer.post(`${ORG}/sessions`, session)).status).toBe(201);
    expect((await patch(admin, 'viewer@example.test', 'viewer')).status).toBe(200);
    expect((await viewer.post(`${ORG}/sessions`, session)).status).toBe(403);
    expect((await api.audit()).filter(({ action }) => action === 'member.role')).toMatchObject([
      { detail: { before: 'viewer', after: 'member' } },
      { detail: { before: 'member', after: 'viewer' } },
    ]);
  });

  it('always leave an admin and an owner', async () => {
    const reason = async (answer: ReturnType<typeof patch>) => {
      const { status, body } = await answer;
      return [status, body.error.details?.['reason']];
    };
    expect(await reason(patch(admin, 'admin@example.test', 'member'))).toEqual([409, 'last_admin']);
    expect(await reason(remove(admin, 'admin@example.test'))).toEqual([409, 'last_admin']);
    expect(await reason(patch(admin, 'admin@example.test', 'owner'))).toEqual([403, 'own_role_up']);
    expect(await reason(patch(admin, 'member@example.test', 'owner'))).toEqual([403, 'only_owners']);
    await setRole('member2@example.test', 'owner');
    const owner = await api.browser('member2@example.test');
    expect(await reason(remove(admin, 'member2@example.test'))).toEqual([403, 'only_owners']);
    expect(await reason(patch(owner, 'member2@example.test', 'member'))).toEqual([409, 'last_owner']);
    expect((await patch(owner, 'member@example.test', 'owner')).status).toBe(200);
    expect((await patch(owner, 'member2@example.test', 'member')).status).toBe(200);
    await setRole('member@example.test', 'member');
  });

  it('keep one admin also when two of them step down at once', async () => {
    await setRole('member2@example.test', 'admin');
    const other = await api.browser('member2@example.test');
    const answers = await Promise.all([
      patch(admin, 'admin@example.test', 'member'),
      patch(other, 'member2@example.test', 'member'),
    ]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    await setRole('admin@example.test', 'admin');
    await setRole('member2@example.test', 'member');
  });
});

describe('invitations', () => {
  const invite = (browser: TestBrowser, body: object) =>
    browser.post<Invitation & { error?: { code: string } }>(`${ORG}/invitations`, body);

  /** Signs the newcomer in and returns where the browser ends up. */
  const signIn = async (claims: object = {}) => {
    const started = await fetch(`${api.url}/auth/login`, { redirect: 'manual' });
    idp.fault = { claims: { ...claims } };
    const callback = idp.authorize(started.headers.get('location') ?? '');
    const cookies = started.headers.getSetCookie().map((line) => line.split(';', 1)[0] ?? '');
    const answer = await fetch(`${api.url}${callback.pathname}${callback.search}`, {
      redirect: 'manual',
      headers: { cookie: cookies.join('; '), accept: 'text/html' },
    });
    const session = answer.headers.getSetCookie().find((line) => line.startsWith('yoke_session='));
    return {
      location: answer.headers.get('location'),
      browser: new TestBrowser(api.url, session?.split(';', 1)[0] ?? ''),
    };
  };

  it('are for people who manage members, up to their own role', async () => {
    expect((await invite(member, { email: 'x@example.test' })).status).toBe(403);
    expect((await member.get(`${ORG}/invitations`)).status).toBe(403);
    expect((await invite(admin, { email: 'x@example.test', role: 'owner' })).status).toBe(403);
    expect((await invite(admin, { email: 'nobody' })).status).toBe(400);
    expect((await invite(admin, { email: 'member@example.test' })).status).toBe(409);
  });

  it('wait until somebody signs in with the verified address', async () => {
    const created = await invite(admin, { email: 'Newcomer@example.test' });
    expect(created.status).toBe(201);
    expect(InvitationSchema.parse(created.body)).toEqual(created.body);
    expect(created.body).toMatchObject({ status: 'pending', role: 'member' });
    expect((await invite(admin, { email: 'newcomer@example.test' })).status).toBe(409);

    // An address the provider does not vouch for proves nothing.
    expect((await signIn({ email_verified: undefined })).location).toBe(
      '/sign-in/error?reason=no_organization',
    );
    const { location, browser } = await signIn();
    expect(location).toBe('/');
    const me = await browser.get<Me>('/api/v1/me');
    expect(me.body.organizations).toMatchObject([{ slug: 'acme', role: 'member' }]);
    const listed = await admin.get<Page<Invitation>>(`${ORG}/invitations`);
    expect(listed.body.items).toMatchObject([{ status: 'accepted' }]);
    expect((await api.audit()).map(({ action }) => action)).toContain('invitation.accept');
  });

  it('expire after the days that the organization set, and can then be sent again', async () => {
    const DAY = 86_400;
    const set = async (change: object) => {
      const changes = [{ key: 'invitation.lifetimeDays', ...change }];
      const body = { scope: 'organization', changes };
      return (await admin.call('PUT', `${ORG}/settings`, body)).status;
    };
    const lifetime = ({ createdAt, expiresAt }: Invitation) =>
      (Date.parse(expiresAt) - Date.parse(createdAt)) / 1000 / DAY;
    const latest = async () =>
      (await admin.get<Page<Invitation>>(`${ORG}/invitations`)).body.items.map(({ status }) => status);
    expect((await remove(admin, NEWCOMER.email)).status).toBe(204);

    const standard = await invite(admin, { email: 'other@example.test' });
    expect(lifetime(standard.body)).toBe(14);
    expect(await set({ value: 0 })).toBe(400);
    expect(await set({ value: 91 })).toBe(400);
    expect(await set({ value: 1 })).toBe(200);
    const { body } = await invite(admin, { email: NEWCOMER.email });
    expect(lifetime(body)).toBe(1);

    api.clock.advance(DAY);
    expect((await latest()).slice(0, 2)).toEqual(['expired', 'pending']);
    expect((await signIn()).location).toBe('/sign-in/error?reason=no_organization');
    expect((await admin.call('DELETE', `${ORG}/invitations/${body.id}`)).status).toBe(404);

    expect((await invite(admin, { email: NEWCOMER.email })).status).toBe(201);
    expect((await latest()).slice(0, 2)).toEqual(['pending', 'expired']);
    expect((await signIn()).location).toBe('/');
    expect(await set({ clear: true })).toBe(200);
  });

  it('do nothing once revoked', async () => {
    expect((await remove(admin, NEWCOMER.email)).status).toBe(204);
    const { body } = await invite(admin, { email: NEWCOMER.email });
    const path = `${ORG}/invitations/${body.id}`;
    expect((await admin.call('DELETE', path)).status).toBe(204);
    expect((await admin.call('DELETE', path)).status).toBe(404);
    expect((await signIn()).location).toBe('/sign-in/error?reason=no_organization');
  });
});

describe('removing a member', () => {
  it('ends their streams, sessions and credentials here, and leaves everybody else alone', async () => {
    const { body: account } = await member.post<HarnessAccountView>(`${ORG}/harness-accounts`, {
      harness: 'codex',
      mode: 'api_key',
      label: 'mine',
      scope: 'personal',
      credential: 'sk-synthetic-0123456789abcdef',
    });
    const connector = await member.post<{ id: string }>(`${ORG}/connectors`, {
      name: 'mine',
      displayName: 'Mine',
      scope: 'personal',
      transport: 'http',
      url: 'https://mcp.test',
      auth: 'none',
    });
    expect(connector.status).toBe(201);
    const session = await api.createSession(member, { firstMessage: 'hello' });
    const { machine } = await bootMachine(api, session.id);
    const others = await api.createSession(admin);
    const stream = await TestEventSource.open(member, session.id);
    const adminStream = await TestEventSource.open(admin, others.id);
    await stream.waitFor('snapshot');

    expect((await remove(admin, 'member@example.test')).status).toBe(204);
    // Polling is off in these tests, so the removal itself did it.
    await until(() => stream.ended, 'the stream to end');
    expect(adminStream.ended).toBe(false);
    adminStream.close();
    expect((await member.get(`${ORG}/sessions/${session.id}`)).status).toBe(404);
    expect((await member.get<Me>('/api/v1/me')).body).toMatchObject({
      organizations: [],
      activeOrganizationSlug: null,
    });

    const ended = await admin.get<Session>(`${ORG}/sessions/${session.id}`);
    expect(ended.body.status).toBe('archived');
    const jobs = await api.db.owner
      .selectFrom('jobs')
      .select('payload')
      .where('kind', '=', 'vm.destroy')
      .execute();
    expect(jobs).toEqual([{ payload: { machineId: machine.id, reason: 'user_removed' } }]);
    const revoked = await api.db.owner
      .selectFrom('harness_accounts')
      .select(['id', 'revoked_at'])
      .where('id', '=', account.id)
      .executeTakeFirstOrThrow();
    expect(revoked.revoked_at).not.toBeNull();
    const connectors = await api.db.owner.selectFrom('connectors').select('removed_at').execute();
    expect(connectors.every(({ removed_at }) => removed_at !== null)).toBe(true);
    expect((await api.audit()).findLast(({ action }) => action === 'member.remove')?.detail).toEqual({
      role: 'member',
      sessionsEnded: 1,
      credentialsRevoked: 1,
    });
    expect((await members()).map(({ user }) => user.email)).not.toContain('member@example.test');
    expect((await remove(admin, 'member@example.test')).status).toBe(404);
  });

  it('leaves no session behind that was being created', async () => {
    const other = await api.browser('member2@example.test');
    const create = () =>
      other.post(`${ORG}/sessions`, { projectId: api.acme.projectId, harness: 'fake', firstMessage: 'x' });
    const [, ...created] = await Promise.all([remove(admin, 'member2@example.test'), create(), create()]);
    expect(created.every(({ status }) => status === 201 || status === 404)).toBe(true);
    const open = await api.db.owner
      .selectFrom('sessions')
      .select('id')
      .where('owner_user_id', '=', await idOf('member2@example.test'))
      .where('status', '=', 'open')
      .execute();
    expect(open).toEqual([]);
  });
});
