import { randomUUID } from 'node:crypto';
import { AuditEntry, Message, page, PostMessageAccepted, Session } from '@yoke/contracts';
import { beforeAll, describe, expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, newSession, ORG } from '../support/conversation.ts';

let admin: Browser;
let member: Browser;
let viewer: Browser;
beforeAll(async () => {
  [admin, member, viewer] = await Promise.all([
    Browser.signIn('admin'),
    Browser.signIn('member'),
    Browser.signIn('viewer'),
  ]);
});

describe('sign-in and tenancy (R15, R16, R18)', () => {
  it('signs users in through the identity provider, with their organizations and roles', () => {
    const roles = ({ me }: Browser) => me.organizations.map(({ slug, role }) => `${slug}: ${role}`);
    expect(admin.me.user.email).toBe('admin@example.test');
    expect(roles(admin)).toEqual(['acme: admin', 'globex: viewer']);
    expect(roles(member)).toEqual(['acme: member']);
    expect(roles(viewer)).toEqual(['acme: viewer']);
    for (const { me } of [admin, member, viewer]) expect(me.activeOrganizationSlug).toBe('acme');
  });

  it('hides an organization from everyone outside it', async () => {
    for (const path of ['/orgs/globex/projects', '/orgs/globex/sessions', '/orgs/no-such-org/projects']) {
      expect(await member.refusal(path), path).toBe('404 not_found');
    }
    expect(await admin.refusal('/orgs/globex/projects')).toBe('ok');
  });

  it('lets a viewer look but not act', async () => {
    const { path } = await Conversation.start(member);
    expect(await viewer.refusal(`${ORG}/projects`)).toBe('ok');
    const create = post(await newSession(viewer, 'hello'));
    expect(await viewer.refusal(`${ORG}/sessions`, create)).toBe('403 forbidden');
    expect(await viewer.refusal(`${path}/messages`, post({ body: 'hello' }))).toBe('403 forbidden');
    expect(await viewer.refusal(`${path}/end`, post())).toBe('403 forbidden');
    expect(await viewer.refusal(path)).toBe('404 not_found');
  });

  it("hides an admin's session from a member, and lets an admin read a member's session only", async () => {
    const theirs = await Conversation.start(admin);
    for (const rest of ['', '/messages', '/events', '/approvals']) {
      expect(await member.refusal(theirs.path + rest), rest).toBe('404 not_found');
    }
    expect(await member.refusal(`${theirs.path}/messages`, post({ body: 'x' }))).toBe('404 not_found');
    expect(await member.refusal(`${ORG}/sessions?owner=all`)).toBe('403 forbidden');

    const ours = await Conversation.start(member);
    expect((await admin.get(ours.path, Session)).ownerUserId).toBe(member.me.user.id);
    expect(await admin.refusal(`${ours.path}/messages`, post({ body: 'x' }))).toBe('403 forbidden');
    expect(await ours.messages()).toEqual([]);
  });

  it('refuses an unsafe request without the CSRF token, and any request without a session', async () => {
    const { headers, ...request } = post(await newSession(member));
    const forged = { ...request, headers: { ...headers, 'x-csrf-token': '' } };
    expect(await member.refusal(`${ORG}/sessions`, forged)).toBe('403 csrf_failed');
    const stolen = { ...request, headers: { ...headers, 'x-csrf-token': admin.me.csrfToken } };
    expect(await member.refusal(`${ORG}/sessions`, stolen)).toBe('403 csrf_failed');
    expect(await new Browser().refusal('/me')).toBe('401 unauthenticated');
  });
});

describe('idempotency (R26)', () => {
  it('creates one session for a repeated request, also when both arrive at once', async () => {
    const key = randomUUID();
    const input = { ...(await newSession(member)), title: `Once ${key}` };
    const create = () => member.post(`${ORG}/sessions`, Session, input, key);
    const [first, second] = await Promise.all([create(), create()]);
    expect(second.id).toBe(first.id);
    expect((await create()).id).toBe(first.id);
    const { items } = await member.get(`${ORG}/sessions?limit=100`, page(Session));
    expect(items.filter(({ title }) => title === input.title)).toHaveLength(1);

    const other = post({ ...input, title: 'Another one' }, key);
    expect(await member.refusal(`${ORG}/sessions`, other)).toBe('409 idempotency_key_reused');
    await member.post(`${ORG}/sessions/${first.id}/end`, Session);
  });

  it('stores one message and one turn for a repeated request, also when both arrive at once', async () => {
    const conversation = await Conversation.start(member);
    const key = randomUUID();
    const path = `${conversation.path}/messages`;
    const send = () => member.post(path, PostMessageAccepted, { body: 'only once' }, key);
    const [first, second] = await Promise.all([send(), send()]);
    expect(second).toEqual(first);
    expect(await conversation.answer(first.turnId)).toBe('Echo: only once');
    expect(await send()).toEqual(first);
    const { items } = await member.get(path, page(Message));
    expect(items.map(({ role, body }) => `${role}: ${body}`)).toEqual([
      'user: only once',
      'assistant: Echo: only once',
    ]);
    expect(await member.refusal(path, post({ body: 'something else' }, key))).toBe(
      '409 idempotency_key_reused',
    );
  });
});

describe('audit (R24)', () => {
  it('is for admins only', async () => {
    expect((await admin.get(`${ORG}/audit`, page(AuditEntry))).items.length).toBeGreaterThan(0);
    for (const user of [member, viewer]) expect(await user.refusal(`${ORG}/audit`)).toBe('403 forbidden');
  });
});
