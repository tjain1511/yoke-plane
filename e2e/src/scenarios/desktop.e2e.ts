import { AccessGrant, AccessOpened, AccessServerFrame, AccessState } from '@yoke/contracts';
import { RfbClient } from '@yoke/testing/rfb-client';
import { beforeAll, describe, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { START, until } from '../support/settings.ts';

let member: Browser;
beforeAll(async () => {
  member = await Browser.signIn('member');
});

/** A VNC client in the place of the web app. */
function look(opened: AccessOpened) {
  const frames: AccessServerFrame[] = [];
  const socket = member.openSocket(`${opened.streamPath}?ticket=${opened.ticket}`, {});
  const client = new RfbClient((bytes) => {
    socket.send(bytes);
  });
  socket.on('error', () => undefined);
  socket.on('message', (data: Buffer, isBinary) => {
    if (isBinary) client.receive(data);
    else frames.push(AccessServerFrame.parse(JSON.parse(data.toString())));
  });
  return { frames, client };
}

describe('the desktop of a machine', () => {
  it('shows a program that the agent starts, until its access is taken away', async () => {
    const conversation = await Conversation.start(member, 'hello');
    await conversation.answer(await conversation.firstTurn());
    const access = `${conversation.path}/access`;
    expect((await member.get(access, AccessState)).desktop).toEqual({
      available: true,
      refusal: null,
      mayDrive: true,
      watchFirst: false,
    });

    const opened = await member.post(access, AccessOpened, { kind: 'desktop' });
    const { frames, client } = look(opened);
    await until('the desktop', START, () => client.updates > 0 || undefined);
    expect(frames.map(({ type }) => type)).toEqual(['preparing', 'ready']);
    expect([client.width, client.height]).toEqual([1280, 800]);

    const colour = '#336699';
    expect(client.shareOf(colour)).toBe(0);
    const turnId = await conversation.send(`/show ${colour}`);
    expect(await conversation.answer(turnId)).toBe(`Shown in ${colour}`);
    await until('the window', START, () => {
      client.look(false);
      return client.shareOf(colour) > 0.05 || undefined;
    });

    await member.call(`${access}/${opened.grant.id}`, { method: 'DELETE' });
    await until('the end', START, () => frames.some(({ type }) => type === 'ended') || undefined);
    expect(frames.at(-1)).toEqual({ type: 'ended', reason: 'ended_by_user' });
    const grant = await member.get(`${access}/${opened.grant.id}`, AccessGrant);
    expect(grant).toMatchObject({ kind: 'desktop', endReason: 'ended_by_user' });
  });
});
