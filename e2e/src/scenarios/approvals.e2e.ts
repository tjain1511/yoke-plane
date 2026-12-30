import { beforeAll, describe, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { APPROVAL_TIMEOUT, CLOCK_DELAY, plusSeconds, PROMPT } from '../support/settings.ts';
import { machinesOf, query } from '../support/stack.ts';

const CREATE_ISSUE = '/tool github create_issue {"title":"x"}';
const ASK = { permissionMode: 'ask' } as const;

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

describe('approvals (R7, R13)', () => {
  it('runs a tool once its user allows it, and not when they decline', async () => {
    const conversation = await Conversation.start(member, CREATE_ISSUE, ASK);
    const { stream } = conversation;
    const allowed = await conversation.firstTurn();
    const question = await conversation.approval(allowed);
    expect(question).toMatchObject({
      connector: 'github',
      tool: 'create_issue',
      arguments: { title: 'x' },
      status: 'pending',
    });
    expect(await conversation.decide(question, 'allow')).toBe('ok');
    await conversation.answer(allowed, PROMPT);
    expect(await stream.next('tool.completed', PROMPT)).toMatchObject({ turnId: allowed, ok: true });
    expect(await stream.next('turn.completed', PROMPT)).toMatchObject({ turnId: allowed, denied: [] });
    expect(await conversation.decide(question, 'deny')).toBe('409 approval_not_pending');

    const declined = await conversation.send(CREATE_ISSUE);
    expect(await conversation.decide(await conversation.approval(declined), 'deny')).toBe('ok');
    expect(await conversation.turnEnd(declined, PROMPT)).toMatchObject({
      type: 'turn.completed',
      denied: ['github/create_issue'],
    });
    const tool = await stream.next('tool.completed', PROMPT, ({ turnId }) => turnId === declined);
    expect(tool).toMatchObject({ ok: false, error: 'declined by user' });
  });

  it('takes no answer from anyone else, and counts as declined when nobody answers', async () => {
    // Owned by the admin, so that the member is another member who may answer their own questions.
    const conversation = await Conversation.start(admin, CREATE_ISSUE, ASK);
    const turnId = await conversation.firstTurn();
    const question = await conversation.approval(turnId);
    expect(await conversation.decide(question, 'allow', viewer)).toBe('403 forbidden');
    expect(await conversation.decide(question, 'allow', member)).toBe('404 not_found');

    const { approval } = await conversation.stream.next('approval.resolved', APPROVAL_TIMEOUT + CLOCK_DELAY);
    expect(approval).toMatchObject({ id: question.id, status: 'expired' });
    expect(await conversation.turnEnd(turnId, PROMPT)).toMatchObject({
      type: 'turn.completed',
      denied: ['github/create_issue'],
    });
    expect(await conversation.decide(question, 'allow')).toBe('409 approval_not_pending');

    const [asked] = await query<{ created_at: Date }>('select created_at from approvals where id = $1', [
      question.id,
    ]);
    const due = plusSeconds(asked?.created_at ?? new Date(0), APPROVAL_TIMEOUT);
    // The deadline comes from the api's clock, read while the row's transaction was already open.
    expect(Math.abs(new Date(question.expiresAt).getTime() - due.getTime())).toBeLessThan(1_000);
  });

  it("does not let an admin answer for a session's owner", async () => {
    const conversation = await Conversation.start(member, CREATE_ISSUE, ASK);
    const turnId = await conversation.firstTurn();
    const question = await conversation.approval(turnId);
    expect(await conversation.decide(question, 'allow', admin)).toBe('403 forbidden');
    expect(await conversation.decide(question, 'deny')).toBe('ok');
    await conversation.turnEnd(turnId, PROMPT);
    expect(await machinesOf(conversation.id)).toHaveLength(1);
  });
});
