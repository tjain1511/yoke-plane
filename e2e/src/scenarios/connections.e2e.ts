import { SecretBindingView, SecretSourceView } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { PROMPT, until } from '../support/settings.ts';

it('goes on without a connection whose sign-in ended, says so, and has it again after the next one', async () => {
  const admin = await Browser.signIn('admin');
  const config = {
    ...{ kind: 'aws_sso', startUrl: 'https://example.awsapps.com/start', ssoRegion: 'eu-west-1' },
    ...{ region: 'eu-west-1', accountId: '111122223333', accountName: 'Staging', roleName: 'ReadOnly' },
  };
  const sources = `${ORG}/secret-sources`;
  const source = await admin.post(sources, SecretSourceView, { name: 'Staging sign-in', config });
  const path = `${sources}/${source.id}`;
  const signIn = async () => {
    await admin.post(`${path}/aws-sign-in`, SecretSourceView);
    await until('the sign-in to be confirmed', PROMPT, async () => {
      const { signIn: now } = await admin.post(`${path}/aws-sign-in/check`, SecretSourceView);
      return now?.status === 'signed_in';
    });
  };
  await signIn();
  const binding = await admin.post(`${ORG}/secret-bindings`, SecretBindingView, {
    sourceId: source.id,
    mode: 'optional',
    delivery: { type: 'environment', variables: { STAGING_SESSION: 'AWS_SESSION_TOKEN' } },
  });

  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, 'hello');
  await conversation.answer(await conversation.firstTurn());
  const chosen = await member.refusal(`${conversation.path}/secret-bindings`, {
    method: 'PUT',
    body: { bindingIds: [binding.id] },
  });
  expect(chosen).toBe('ok');
  expect(await conversation.ask('/env STAGING_SESSION')).toBe('set');
  // Another scenario has a skill on by default for a moment, and then disables it.
  const news = () =>
    conversation.stream
      .all('resource.changed')
      .filter(({ resource }) => resource.kind === 'connection')
      .map(({ resource, problem }) => [resource.name, problem?.reason]);
  expect(news()).toEqual([]);

  // As an administrator of AWS can, or a night.
  expect((await fetch('http://aws-sso:8724/end', { method: 'POST' })).status).toBe(204);
  // The turn runs, and its last answer is what the agent was told.
  expect(await conversation.ask('hello\n/note')).toContain(
    'without the connection "Staging sign-in": its AWS sign-in has expired',
  );
  expect(await conversation.ask('/env STAGING_SESSION')).toBe('unset');
  expect(news()).toEqual([['Staging sign-in', 'its AWS sign-in has expired']]);
  expect((await admin.get(path, SecretSourceView)).failure).toMatchObject({
    code: 'sign_in_required',
    sessions: 1,
  });

  await signIn();
  expect(await conversation.ask('/env STAGING_SESSION')).toBe('set');
  expect(news()).toEqual([
    ['Staging sign-in', 'its AWS sign-in has expired'],
    ['Staging sign-in', undefined],
  ]);
  expect((await admin.get(path, SecretSourceView)).failure).toBeNull();
});
