import { createHash } from 'node:crypto';
import { Attachment, PostMessageAccepted } from '@yoke/contracts';
import { pngImage } from '@yoke/testing/images';
import { beforeAll, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';

let member: Browser;
let other: Browser;
beforeAll(async () => {
  [member, other] = await Promise.all([Browser.signIn('member'), Browser.signIn('member2')]);
});

const upload = async (
  browser: Browser,
  image: Buffer,
  name: string,
): Promise<{ status: number; body: unknown }> => {
  const response = await browser.fetch(`${ORG}/attachments?name=${name}`, {
    method: 'POST',
    file: new Uint8Array(image),
  });
  return { status: response.status, body: await response.json() };
};
const digest = (image: Buffer) => createHash('sha256').update(image).digest('hex').slice(0, 8);

it('brings the images of a message to the harness, and back to whoever may read it', async () => {
  const [small, large] = [pngImage(3, 2, { seed: 1 }), pngImage(30, 20, { padding: 3_000_000 })];
  const images = [];
  for (const [image, name] of [
    [small, 'small.png'],
    [large, 'large.png'],
  ] as const) {
    const { status, body } = await upload(member, image, name);
    expect(status).toBe(201);
    images.push(Attachment.parse(body));
  }
  expect(images).toMatchObject([
    { name: 'small.png', mediaType: 'image/png', bytes: small.length, width: 3, height: 2 },
    { name: 'large.png', mediaType: 'image/png', bytes: large.length, width: 30, height: 20 },
  ]);

  const conversation = await Conversation.start(member);
  const send = { body: '', attachmentIds: images.map(({ id }) => id) };
  const path = `${conversation.path}/messages`;
  // Nobody can send what somebody else uploaded.
  expect((await other.call(path, { method: 'POST', body: send })).status).toBe(404);
  const { turnId } = await member.post(path, PostMessageAccepted, send);
  // The scripted harness reads the files that it got.
  expect(await conversation.answer(turnId)).toBe(
    `Images: 2 (image/png ${String(small.length)} bytes ${digest(small)}; ` +
      `image/png ${String(large.length)} bytes ${digest(large)})`,
  );
  expect(await conversation.ask('/images')).toBe('Images: none');

  const [message] = await conversation.messages();
  expect(message?.attachments).toEqual(images);
  const pathOf = (id = '') => `${conversation.path}/attachments/${id}`;
  const shown = await member.fetch(pathOf(images[1]?.id));
  expect(shown.headers.get('content-type')).toBe('image/png');
  expect(shown.headers.get('x-content-type-options')).toBe('nosniff');
  expect(Buffer.from(await shown.arrayBuffer()).equals(large)).toBe(true);
  expect((await other.call(pathOf(images[1]?.id))).status).toBe(404);
});

it('refuses what is no image, whatever it is called', async () => {
  const page = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  expect(await upload(member, page, 'chart.png')).toMatchObject({
    status: 415,
    body: { error: { code: 'image_type_not_supported' } },
  });
});
