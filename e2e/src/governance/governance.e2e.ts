import {
  Invitation,
  Member,
  page,
  Session,
  SettingsHistoryEntry,
  type SettingKey,
  SettingsPreview,
  SettingsView,
} from '@yoke/contracts';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, newSession, ORG } from '../support/conversation.ts';
import { DESTROY_DELAY, IDLE, LIFETIME, PROMPT, until, waitUntil } from '../support/settings.ts';
import { query, turnRow } from '../support/stack.ts';

// These change what applies to everybody, so nothing else runs at the same time.

const SETTINGS = `${ORG}/settings`;
const CAP = LIFETIME - 30;
let admin: Browser;
let member: Browser;
beforeAll(async () => {
  [admin, member] = await Promise.all([Browser.signIn('admin'), Browser.signIn('member')]);
});

const put = (scope: string, ...changes: object[]) => ({ method: 'PUT', body: { scope, changes } });
const set = async (...changes: object[]) => {
  expect(await admin.refusal(SETTINGS, put('organization', ...changes))).toBe('ok');
};
const setting = ({ settings }: SettingsView, key: SettingKey) =>
  settings.find((candidate) => candidate.key === key);

afterEach(async () => {
  const { settings } = await admin.get(SETTINGS, SettingsView);
  const said = settings.filter(({ own }) => own !== null);
  if (said.length > 0) await set(...said.map(({ key }) => ({ key, clear: true })));
});

describe('settings', () => {
  it('limit the sessions of members, who cannot get around them', async () => {
    const before = await Conversation.start(member);
    const changes = [
      { key: 'session.maxLifetimeSeconds', cap: CAP },
      { key: 'tools.builtinEffect', value: 'deny', locked: true },
    ];
    const preview = await admin.post(`${SETTINGS}/preview`, SettingsPreview, {
      scope: 'organization',
      changes,
    });
    expect(preview.valid).toBe(true);
    expect(preview.affected).toContainEqual({
      key: 'session.maxLifetimeSeconds',
      organizations: 0,
      projects: 0,
      users: 0,
      openSessions: 1,
    });
    await set(...changes);

    const conversation = await Conversation.start(member, '/tool github create_issue {"title":"x"}');
    expect((await conversation.session()).effective).toMatchObject({
      maxLifetimeSeconds: CAP,
      idleTimeoutSeconds: IDLE,
      sources: { 'vm.max_lifetime': 'organization' },
    });
    const turnId = await conversation.firstTurn();
    expect(await conversation.turnEnd(turnId)).toMatchObject({
      type: 'turn.completed',
      denied: ['github/create_issue'],
    });
    expect(conversation.stream.all('approval.required')).toEqual([]);
    // The one that was open keeps what it was created with.
    expect((await before.session()).effective.maxLifetimeSeconds).toBe(LIFETIME);

    const wider = { key: 'session.maxLifetimeSeconds', value: CAP + 1 };
    expect(await member.refusal(SETTINGS, put('organization', wider))).toBe('403 forbidden');
    expect(await member.refusal(SETTINGS, put('user', wider))).toBe('422 not_allowed_by_policy');
    const allow = { key: 'tools.builtinEffect', value: 'allow' };
    expect(await member.refusal(SETTINGS, put('user', allow))).toBe('422 setting_locked');
    const input = { ...(await newSession(member)), maxLifetimeSeconds: CAP + 1 };
    expect(await member.refusal(`${ORG}/sessions`, post(input))).toBe('422 not_allowed_by_policy');
  });

  it('go back to an earlier state as a new change', async () => {
    await set({ key: 'session.idleTimeoutSeconds', value: 10 });
    const [first] = (await admin.get(`${SETTINGS}/history`, page(SettingsHistoryEntry))).items;
    await set({ key: 'session.idleTimeoutSeconds', value: 11, locked: true });
    const restored = await admin.post(`${SETTINGS}/rollback`, SettingsView, { entryId: first?.id });
    expect(setting(restored, 'session.idleTimeoutSeconds')?.own).toEqual({ value: 10, locked: false });
    const { items } = await admin.get(`${SETTINGS}/history`, page(SettingsHistoryEntry));
    expect(items[0]).toMatchObject({ rollbackTo: first?.id, actor: { email: 'admin@example.test' } });
  });

  it('allow one session at a time, and the next when it has ended', async () => {
    // Machines of earlier tests may still be on their way out, and they count.
    await until('no live machine', DESTROY_DELAY, async () => {
      const live = await query("select 1 from session_vms where status not in ('destroyed', 'failed')");
      return live.length === 0;
    });
    await set({ key: 'quota.maxConcurrentSessionsPerUser', value: 1 });
    const first = await Conversation.start(member, 'hello');
    await first.answer(await first.firstTurn());
    const input = await newSession(member, 'hello');
    expect(await member.refusal(`${ORG}/sessions`, post(input))).toBe('429 quota_exceeded');
    await first.end();
    await first.machineToBe('destroyed', DESTROY_DELAY);
    const second = await Conversation.start(member, 'hello');
    expect(await second.answer(await second.firstTurn())).toBe('Echo: hello');
  });
});

describe('a long conversation', () => {
  it('continues on a new machine from a summary and the newest messages (R5)', async () => {
    const budgetChars = 1_500;
    const summaryChars = 600;
    await set(
      { key: 'session.maxLifetimeSeconds', value: 25 },
      { key: 'restore.budgetChars', value: budgetChars },
      { key: 'restore.summaryChars', value: summaryChars },
    );
    const conversation = await Conversation.start(member, '/remember colour=teal');
    await conversation.answer(await conversation.firstTurn());
    for (let index = 0; index < 8; index++) {
      await conversation.ask(`question ${String(index)} ${'x'.repeat(200)}`);
    }
    const old = await conversation.machine();
    expect(old.generation).toBe(1);
    await waitUntil(old.lifetime_deadline_at);
    await conversation.machineToBe('destroyed', DESTROY_DELAY);
    const before = await conversation.messages();

    // What the harness on the new machine was given.
    const turnId = await conversation.send('/restored');
    const text = await conversation.answer(turnId);
    expect((await turnRow(turnId)).generation).toBe(2);
    const omitted = Number(/\((\d+) older messages were omitted;/.exec(text)?.[1]);
    const kept = before.slice(omitted);
    const newest = kept.map(({ role, body }) => `${role === 'user' ? 'User' : 'Assistant'}: ${body}`);
    expect(kept.length).toBeGreaterThan(0);
    const [, afterHeader = ''] = text.split('Answers and results are not in it:\n');
    const [summary = '', messages] = afterHeader.split('\n\nThe newest messages in full:\n\n');
    expect(messages).toBe(newest.join('\n'));
    expect(summary).toContain('First request: /remember colour=teal\n');
    expect(summary).toContain('- question ');
    expect(summary.length).toBeLessThanOrEqual(summaryChars);
    const size = kept.reduce((sum, { body }) => sum + body.length, summary.length);
    expect(size).toBeLessThanOrEqual(budgetChars);
    // Said only in a message that did not fit.
    expect(messages).not.toContain('teal');
    expect(await conversation.ask('/recall colour')).toBe('teal');
  });
});

describe('members', () => {
  it('lose everything here at once, and come back by invitation', async () => {
    const leaver = await Browser.signIn('member2');
    const conversation = await Conversation.start(leaver, 'hello');
    await conversation.answer(await conversation.firstTurn());
    const path = `${ORG}/members/${leaver.me.user.id}`;
    expect(await member.refusal(path, { method: 'DELETE' })).toBe('403 forbidden');
    expect(await admin.refusal(path, { method: 'DELETE' })).toBe('ok');

    await until('the stream to end', PROMPT, () => conversation.stream.ended);
    expect(await leaver.refusal(conversation.path)).toBe('404 not_found');
    await conversation.machineToBe('destroyed', DESTROY_DELAY);
    expect((await admin.get(conversation.path, Session)).status).toBe('archived');
    const reasons = await query<{ reason: string }>(
      `select detail->>'reason' as reason from audit_log
       where action = 'machine.destroyed' and detail->>'sessionId' = $1`,
      [conversation.id],
    );
    expect(reasons).toEqual([{ reason: 'user_removed' }]);

    const invitation = await admin.post(`${ORG}/invitations`, Invitation, { email: 'member2@example.test' });
    expect(invitation.status).toBe('pending');
    const back = await Browser.signIn('member2');
    expect(back.me.organizations).toMatchObject([{ slug: 'acme', role: 'member' }]);
    const { items } = await admin.get(`${ORG}/members`, page(Member));
    expect(items.map(({ user }) => user.email)).toContain('member2@example.test');
    // Being a member again, they see the conversation they had.
    expect((await conversation.session()).status).toBe('archived');
  });
});
