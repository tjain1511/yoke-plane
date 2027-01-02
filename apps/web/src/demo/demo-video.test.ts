import { Session, StoredSessionEvent } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { videoScenes } from './demo-video.ts';

it('keeps recorded chats and their turns consistent with the video captions', () => {
  const scenes = videoScenes(Date.now());
  expect(scenes.map(({ session }) => [session.harness, session.model, session.provider?.kind])).toEqual([
    ['codex', 'gpt-5.5', 'aws-ec2'],
    ['claude-code', 'opus', 'daytona'],
  ]);
  for (const { session, events } of scenes) {
    Session.parse(session);
    const turns = events
      .map((event) => StoredSessionEvent.parse(event))
      .filter((event) => event.type === 'turn.started');
    expect(turns).toMatchObject([{ model: session.model }]);
  }
});
