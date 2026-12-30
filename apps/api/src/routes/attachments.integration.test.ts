import { hash } from 'node:crypto';
import { request } from 'node:http';
import {
  type Attachment,
  type ErrorEnvelope,
  type HarnessModelsView,
  type Message,
  type PostMessageAccepted,
  type Session,
  type SettingKey,
} from '@yoke/contracts';
import { databaseAttachmentStore, type Page, withTenant } from '@yoke/db';
import { pngImage } from '@yoke/testing/images';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, currentMachine, notifyMachine, RawRuntime, startRuntime } from '../testing/runtime.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORG = '/api/v1/orgs/acme';
const PNG = pngImage(4, 3);

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
let viewer: TestBrowser;
const cleanups: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  api = await startTestApi({ env: { YOKE_ENABLED_HARNESSES: 'fake,antigravity' } });
  [admin, member, member2, viewer] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
    api.browser('viewer@example.test'),
  ]);
});
afterAll(() => api.close());
beforeEach(() => api.db.owner.deleteFrom('settings_values').execute());
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function set(...changes: { key: SettingKey; value?: unknown; locked?: boolean }[]): Promise<void> {
  const answer = await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes });
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
}

interface Upload {
  query?: string;
  type?: string;
}
async function upload(browser: TestBrowser, content: Buffer | string, options: Upload = {}) {
  const { query = 'name=a.png', type = 'application/octet-stream' } = options;
  const body = Buffer.from(content);
  const headers = { 'content-type': type };
  const response = await browser.fetch('POST', `${ORG}/attachments?${query}`, body, headers);
  return { status: response.status, body: (await response.json()) as Attachment & ErrorEnvelope };
}
const uploaded = async (browser: TestBrowser, content: Buffer = PNG, query?: string): Promise<Attachment> => {
  const { status, body } = await upload(browser, content, query === undefined ? {} : { query });
  if (status !== 201) throw new Error(JSON.stringify(body));
  return body;
};
const refused = async (answer: Promise<{ status: number; body: ErrorEnvelope }>) => {
  const { status, body } = await answer;
  return `${String(status)} ${body.error.code}`;
};
const send = <T = PostMessageAccepted>(browser: TestBrowser, sessionId: string, body: object) =>
  browser.post<T>(`${ORG}/sessions/${sessionId}/messages`, body);
const messagesOf = async (sessionId: string) =>
  (await member.get<Page<Message>>(`${ORG}/sessions/${sessionId}/messages`)).body.items;
const pathOf = (sessionId: string, id: string) => `${ORG}/sessions/${sessionId}/attachments/${id}`;

describe('an upload', () => {
  it('is what its bytes say, whatever it claims to be', async () => {
    const { status, body } = await upload(member, PNG, { query: 'name=chart.gif', type: 'text/html' });
    expect(status).toBe(201);
    expect(body).toEqual({
      ...{ id: body.id, name: 'chart.gif', mediaType: 'image/png', bytes: PNG.length, width: 4, height: 3 },
    });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><script>x</script></svg>';
    for (const content of [svg, '<!doctype html><script>x</script>', 'PNG', '', PNG.subarray(0, 20)]) {
      const answer = upload(member, content, { type: 'image/png' });
      expect(await refused(answer)).toBe('415 image_type_not_supported');
    }
    expect(await refused(upload(member, pngImage(8001, 1)))).toBe('413 image_too_large');
  });

  it('may be as large as the settings say, and is not read any further', async () => {
    await set({ key: 'chat.images.maxBytes', value: 2_048 });
    const room = 2_048 - PNG.length - 12;
    await uploaded(member, pngImage(4, 3, { padding: room }));
    const { status, body } = await upload(member, pngImage(4, 3, { padding: room + 1 }));
    expect(status).toBe(413);
    expect(body.error).toMatchObject({
      code: 'image_too_large',
      details: { limit: 2_048, setting: 'chat.images.maxBytes', scope: 'organization' },
    });

    // Without a length nobody knows how much comes. It is refused long before all of it was sent.
    const answer = await new Promise<{ status: number | undefined; sent: number }>((resolve, reject) => {
      let sent = 0;
      const outgoing = request(`${api.url}${ORG}/attachments`, {
        method: 'POST',
        headers: { ...member.headers, 'transfer-encoding': 'chunked' },
      });
      const timer = setInterval(() => {
        outgoing.write(sent === 0 ? PNG : Buffer.alloc(1_024));
        sent += 1;
      }, 5);
      outgoing.on('error', reject);
      outgoing.on('response', (response) => {
        clearInterval(timer);
        resolve({ status: response.statusCode, sent });
        outgoing.destroy();
      });
    });
    expect(answer.status).toBe(413);
    expect(answer.sent).toBeLessThan(1_000);
  });

  it('needs somebody who may send messages, where images are allowed', async () => {
    expect(await refused(upload(viewer, PNG))).toBe('403 forbidden');
    await set({ key: 'chat.images.enabled', value: false });
    expect(await refused(upload(member, PNG))).toBe('422 not_allowed_by_policy');
  });

  it('can be taken back until it is sent, by its owner only', async () => {
    const image = await uploaded(member);
    const remove = (browser: TestBrowser) => browser.call('DELETE', `${ORG}/attachments/${image.id}`);
    expect((await remove(member2)).status).toBe(404);
    expect((await remove(member)).status).toBe(204);
    expect((await remove(member)).status).toBe(404);
  });

  it('is limited in number while nothing is sent', async () => {
    for (let index = 0; index < 60; index++) await uploaded(member2);
    expect(await refused(upload(member2, PNG))).toBe('429 quota_exceeded');
    await api.db.owner.deleteFrom('attachments').where('message_id', 'is', null).execute();
  });

  it('works with an API token that may send messages', async () => {
    const create = async (scope: string) => {
      const { body } = await member.post<{ token: string }>('/api/v1/me/tokens', {
        ...{ organizationId: api.acme.organizationId, name: 'images', scopes: [scope] },
      });
      return api.program(body.token);
    };
    expect((await upload(await create('session.message'), PNG)).status).toBe(201);
    expect(await refused(upload(await create('session.read_own'), PNG))).toBe('403 forbidden');
  });
});

describe('a message with images', () => {
  it('has them in its transcript as references, and no bytes anywhere', async () => {
    const session = await api.createSession(member);
    const image = await uploaded(member);
    const { status } = await send(member, session.id, { body: 'Look', attachmentIds: [image.id] });
    expect(status).toBe(202);
    const [message] = await messagesOf(session.id);
    expect(message).toMatchObject({ body: 'Look', attachments: [image] });
    const events = await api.db.owner
      .selectFrom('events')
      .select('payload')
      .where('session_id', '=', session.id)
      .where('type', '=', 'message.created')
      .execute();
    expect(events.map(({ payload }) => payload)).toEqual([expect.objectContaining({ message })]);
    expect(JSON.stringify(events)).not.toContain(PNG.toString('base64').slice(0, 40));
  });

  it('may have no text, but not nothing', async () => {
    const image = await uploaded(member, PNG, 'name=Login%20page.png');
    const session = await api.createSession(member, { attachmentIds: [image.id] });
    expect(session.title).toBe('Login page.png');
    expect(await messagesOf(session.id)).toMatchObject([{ body: '', attachments: [image] }]);
    const empty = send<ErrorEnvelope>(member, session.id, { body: '' });
    expect(await refused(empty)).toBe('400 validation_failed');
    expect(await refused(send(member, session.id, { body: '', attachmentIds: [] }))).toBe(
      '400 validation_failed',
    );
  });

  it('is refused as a whole when one of them cannot be sent', async () => {
    const session = await api.createSession(member);
    const [mine, others] = [await uploaded(member), await uploaded(member2)];
    const attempt = (attachmentIds: string[], more: object = {}) =>
      refused(send<ErrorEnvelope>(member, session.id, { body: 'x', attachmentIds, ...more }));
    expect(await attempt([mine.id, others.id])).toBe('404 not_found');
    expect(await attempt([mine.id, mine.id])).toBe('400 validation_failed');
    expect(await attempt([mine.id], { model: 'fake-fast' })).toBe('422 images_not_supported');
    await set({ key: 'chat.images.maxPerMessage', value: 1 });
    expect(await attempt([mine.id, (await uploaded(member)).id])).toBe('422 too_many_images');
    await set({ key: 'chat.images.maxBytes', value: 1_024 });
    const large = await uploaded(member, pngImage(1, 1, { padding: 900 }));
    await api.db.owner.updateTable('attachments').set({ bytes: 1_025 }).where('id', '=', large.id).execute();
    expect(await attempt([large.id])).toBe('413 image_too_large');
    await set({ key: 'chat.images.enabled', value: false });
    expect(await attempt([mine.id])).toBe('422 not_allowed_by_policy');
    expect(await messagesOf(session.id)).toEqual([]);
    // Nothing of a refused message stays behind, its change of the model neither.
    const { body } = await member.get<Session>(`${ORG}/sessions/${session.id}`);
    expect(body.model).toBeNull();
  });

  it('is offered for each harness that takes them', async () => {
    const image = await uploaded(member);
    const { items } = (await member.get<Page<HarnessModelsView>>(`${ORG}/harness-models`)).body;
    const offers = Object.fromEntries(items.map(({ harness, images }) => [harness, images]));
    const limits = { allowed: true, maxBytes: 5_242_880, maxPerMessage: 6 };
    expect(offers).toEqual({
      fake: { accepted: true, ...limits },
      antigravity: { accepted: true, ...limits },
    });
    const { body: projects } = await member.get<Page<{ id: string }>>(`${ORG}/projects`);
    const answer = member.post(`${ORG}/sessions`, {
      ...{ projectId: projects.items[0]?.id, harness: 'antigravity', attachmentIds: [image.id] },
    });
    // For want of a login, which is asked for first.
    expect((await answer).status).toBe(422);
  });

  it('keeps its images readable after sending them was turned off', async () => {
    const image = await uploaded(member);
    const session = await api.createSession(member, { attachmentIds: [image.id] });
    await set({ key: 'chat.images.enabled', value: false });
    expect((await member.fetch('GET', pathOf(session.id, image.id))).status).toBe(200);
  });
});

describe('looking at an image', () => {
  it('gives the bytes, with headers under which a browser can do nothing else with them', async () => {
    const image = await uploaded(member, PNG, `name=${encodeURIComponent('Ünter\'s "plan".html')}`);
    const session = await api.createSession(member, { attachmentIds: [image.id] });
    const response = await member.fetch('GET', pathOf(session.id, image.id));
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'image/png',
      'content-length': String(PNG.length),
      'content-disposition': `inline; filename="image.png"; filename*=UTF-8''%C3%9Cnter%27s%20%22plan%22.png`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'private, no-cache',
    });
    const etag = response.headers.get('etag') ?? '';
    const again = (browser: TestBrowser) =>
      browser.fetch('GET', pathOf(session.id, image.id), undefined, { 'if-none-match': etag });
    expect((await again(member)).status).toBe(304);
    expect((await again(member2)).status).toBe(404);
  });

  it('is for whoever may read its session, and through no other', async () => {
    const image = await uploaded(member);
    const session = await api.createSession(member, { attachmentIds: [image.id] });
    const others = await api.createSession(member2);
    const status = async (browser: TestBrowser, sessionId = session.id) =>
      (await browser.fetch('GET', pathOf(sessionId, image.id))).status;
    expect(await status(admin)).toBe(200);
    expect(await status(member2)).toBe(404);
    expect(await status(viewer)).toBe(404);
    expect(await status(member2, others.id)).toBe(404);
    // One that was not sent yet has no session, and nobody can look at it.
    const unsent = await uploaded(member);
    expect((await member.fetch('GET', pathOf(session.id, unsent.id))).status).toBe(404);
  });
});

describe('the machine', () => {
  const turnEnd = (turnId: string) =>
    until(async () => {
      const turn = await api.db.owner
        .selectFrom('turns')
        .select(['status', 'error'])
        .where('id', '=', turnId)
        .executeTakeFirstOrThrow();
      return ['completed', 'failed'].includes(turn.status) && turn;
    }, 'the turn to end');
  const answers = async (sessionId: string) =>
    (await messagesOf(sessionId)).filter(({ role }) => role === 'assistant').map(({ body }) => body);

  it('gets the images of a turn whole, also those larger than one frame', async () => {
    const [small, large] = [pngImage(2, 2, { seed: 1 }), pngImage(9, 9, { padding: 1_300_000 })];
    const images = [await uploaded(member, small), await uploaded(member, large)];
    const session = await api.createSession(member, { attachmentIds: images.map(({ id }) => id) });
    const { token } = await bootMachine(api, session.id);
    const client = await startRuntime(api, token);
    cleanups.push(client.stop);
    const turnId = (await messagesOf(session.id))[0]?.turnId ?? '';
    expect(await turnEnd(turnId)).toEqual({ status: 'completed', error: null });
    const digest = (content: Buffer) => hash('sha256', content).slice(0, 8);
    expect(await answers(session.id)).toEqual([
      `Images: 2 (image/png ${String(small.length)} bytes ${digest(small)}; ` +
        `image/png ${String(large.length)} bytes ${digest(large)})`,
    ]);
    expect(client.logs.join('')).not.toContain(large.toString('base64').slice(0, 40));

    const next = await api.post(member, session.id, '/images');
    await notifyMachine(api, await currentMachine(api, session.id));
    await turnEnd(next.turnId);
    expect((await answers(session.id)).at(-1)).toBe('Images: none');
  });

  it('gets no image but those of the turn it was given', async () => {
    const [mine, other] = [await uploaded(member), await uploaded(member)];
    const session = await api.createSession(member, { attachmentIds: [mine.id] });
    const { turnId: queued } = (await send(member, session.id, { body: 'later', attachmentIds: [other.id] }))
      .body;
    const { token } = await bootMachine(api, session.id);
    const runtime = await RawRuntime.open(api);
    cleanups.push(async () => {
      runtime.drop();
      return Promise.resolve();
    });
    runtime.send({
      ...{ type: 'hello', protocol: 1, token, runtimeVersion: 'raw', harnesses: ['fake'], images: true },
    });
    const { turnId, images } = await runtime.next('turn.start');
    expect(images).toEqual([mine]);
    const asks = [
      { turnId, attachmentId: mine.id, offset: 0 },
      { turnId, attachmentId: mine.id, offset: PNG.length },
      { turnId, attachmentId: other.id, offset: 0 },
      { turnId: queued, attachmentId: other.id, offset: 0 },
      { turnId: crypto.randomUUID(), attachmentId: mine.id, offset: 0 },
    ];
    const results = [];
    for (const [index, ask] of asks.entries()) {
      runtime.send({ type: 'image.request', requestId: crypto.randomUUID(), ...ask });
      results.push((await runtime.next('image.result', index + 1)).result);
    }
    expect(results).toEqual([
      { ok: true, data: PNG.toString('base64') },
      ...[1, 2, 3, 4].map(() => ({ ok: false, error: expect.any(String) as string })),
    ]);
  });

  it('that cannot fetch images fails the turn instead of hiding them', async () => {
    const image = await uploaded(member);
    const session = await api.createSession(member, { attachmentIds: [image.id] });
    const { token } = await bootMachine(api, session.id);
    const old = await RawRuntime.connect(api, token);
    cleanups.push(async () => {
      old.drop();
      return Promise.resolve();
    });
    const turnId = (await messagesOf(session.id))[0]?.turnId ?? '';
    expect(await turnEnd(turnId)).toEqual({
      status: 'failed',
      error: 'the machine of this session is too old to take images',
    });
    expect(old.all('turn.start')).toEqual([]);
  });
});

it('sends a message again with copies of its images', async () => {
  const image = await uploaded(member);
  const session = await api.createSession(member, { attachmentIds: [image.id] });
  expect((await send(member, session.id, { body: '', attachmentIds: [image.id] })).status).toBe(202);
  const [first, second] = await messagesOf(session.id);
  expect(first?.attachments).toEqual([image]);
  const copy = second?.attachments?.[0];
  expect(copy).toEqual({ ...image, id: copy?.id });
  expect(copy?.id).not.toBe(image.id);
  const content = await withTenant(api.db.app, api.acme, (trx) =>
    databaseAttachmentStore.read(trx, api.acme, copy?.id ?? ''),
  );
  expect(content && Buffer.from(content).equals(PNG)).toBe(true);
});
