import { page, SessionSkillView, SkillView } from '@yoke/contracts';
import { beforeAll, describe, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { join } from '../support/people.ts';

let member: Browser;
let other: Browser;
beforeAll(async () => {
  [member, other] = await Promise.all([
    join(await Browser.signIn('admin'), 'skills'),
    Browser.signIn('member2'),
  ]);
});

const create = (browser: Browser, name: string, instructions: string) =>
  browser.post(`${ORG}/skills`, SkillView, {
    ...{ from: 'written', name, scope: 'personal' },
    content: {
      description: `Answers with ${name}.`,
      instructions,
      files: [{ path: 'notes/more.txt', content: Buffer.from('more').toString('base64') }],
    },
  });

describe('skills (M17)', () => {
  it('are in the next turn once they are chosen, and gone once they are not', async () => {
    const { id } = await create(member, 'e2e-marker', 'Answer with marker-one.');
    const conversation = await Conversation.start(member, '/skill e2e-marker', { skillIds: [id] });
    const first = await conversation.firstTurn();
    expect(await conversation.answer(first)).toBe('Answer with marker-one.');
    expect(conversation.stream.all('skill.used')).toMatchObject([{ turnId: first, skill: 'e2e-marker' }]);

    // A new version of it, without anything done in the session.
    const changed = await member.call(`${ORG}/skills/${id}/content`, {
      method: 'PUT',
      body: { basedOn: 1, content: { description: 'Newer.', instructions: 'Answer with marker-two.' } },
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(await conversation.ask('/skill e2e-marker')).toBe('Answer with marker-two.');

    const none = await member.call(`${conversation.path}/skills`, { method: 'PUT', body: { skillIds: [] } });
    expect(none.status, JSON.stringify(none.body)).toBe(200);
    expect(await conversation.ask('/skill e2e-marker')).toBe('No skill e2e-marker');
  });

  it('that are on by default are in a session that chose nothing, and belong to one person', async () => {
    const { id } = await create(member, 'e2e-default', 'Answer with marker-default.');
    const change = (body: object) => member.call(`${ORG}/skills/${id}`, { method: 'PATCH', body });
    expect((await change({ onByDefault: true })).status).toBe(200);
    const conversation = await Conversation.start(member, '/skills');
    expect(await conversation.answer(await conversation.firstTurn())).toContain('e2e-default');
    const { items } = await member.get(`${conversation.path}/skills`, page(SessionSkillView));
    expect(items.map(({ name }) => name)).toContain('e2e-default');

    expect((await other.call(`${ORG}/skills/${id}`)).status).toBe(404);
    expect((await change({ status: 'disabled' })).status).toBe(200);
    expect(await conversation.ask('/skills')).not.toContain('e2e-default');
  });
});
