import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { type IncomingHttpHeaders, type IncomingMessage, request as httpRequest } from 'node:http';
import { dirname, join } from 'node:path';
import type { Preview, Session, SessionOutputs, SettingKey } from '@yoke/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, notifyMachine, startRuntime } from '../testing/runtime.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORG = '/api/v1/orgs/acme';
const PAGES = 'http://ports.localhost:8080';
const ORIGIN = 'http://previews.ports.localhost:8080';
let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
const cleanups: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  api = await startTestApi({ env: { YOKE_PORTS_URL: PAGES } });
  [admin, member, member2] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
  ]);
});
afterAll(() => api.close());
beforeEach(() => api.db.owner.deleteFrom('settings_values').execute());
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const at = (session: Pick<Session, 'id'>, rest: string) => `${ORG}/sessions/${session.id}/${rest}`;
const outputs = async (session: Session) => (await member.get<SessionOutputs>(at(session, 'outputs'))).body;
async function set(key: SettingKey, value: unknown) {
  const answer = await admin.call('PUT', `${ORG}/settings`, {
    scope: 'organization',
    changes: [{ key, value }],
  });
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
}

async function start(files: Record<string, string | Buffer> = {}) {
  const session = await api.createSession(member);
  const { machine, token } = await bootMachine(api, session.id);
  const { workdir, stop } = await startRuntime(api, token);
  cleanups.push(stop);
  await until(async () => (await outputs(session)).files.available, 'the machine to answer');
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(workdir, path)), { recursive: true });
    await writeFile(join(workdir, path), content);
  }
  const turn = async (text: string) => {
    const { turnId } = await api.post(member, session.id, text);
    await notifyMachine(api, machine);
    await until(async () => {
      const turns = api.db.owner.selectFrom('turns').select('status').where('id', '=', turnId);
      return (await turns.executeTakeFirst())?.status === 'completed';
    }, 'the end of the turn');
  };
  return { session, turn };
}

async function visit(
  address: string,
  { method = 'GET', headers = {} }: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number | undefined; headers: IncomingHttpHeaders; body: Buffer; text: string }> {
  const { host, pathname, search } = new URL(address);
  // Not through a URL, which would tidy up the path.
  const asked = httpRequest(api.url, {
    ...{ method, agent: false, path: `${pathname}${search}` },
    headers: { host, ...headers },
  });
  asked.end();
  const [response] = (await once(asked, 'response')) as [IncomingMessage];
  const parts: Buffer[] = [];
  for await (const part of response) parts.push(part as Buffer);
  const body = Buffer.concat(parts);
  return { status: response.statusCode, headers: response.headers, body, text: body.toString() };
}
const preview = (session: Session, body: object, browser = member) =>
  browser.post<Preview>(at(session, 'previews'), body);
async function shown(session: Session, body: object) {
  const answer = await preview(session, body);
  expect(answer.status).toBe(200);
  const { url } = answer.body;
  if (url === null) throw new Error('there is no address');
  return { url, folder: url.slice(0, url.lastIndexOf('/') + 1) };
}

const SITE = {
  'site/index.html': '<!doctype html><title>Site</title><link rel="stylesheet" href="css/a.css">',
  'site/css/a.css': 'body { color: teal }',
  'site/.env': 'TOKEN=not-a-real-one',
  'site/notes.zip': 'PK',
  'site/clip.mp4': Buffer.concat([Buffer.from('\0\0\0 ftypisom'), Buffer.from('0123456789')]),
  'secret.txt': 'above the folder',
  'drawing.svg': '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
};

describe('the preview of a page', () => {
  it('has an origin of its own, and rules that keep it alone', async () => {
    const { session } = await start(SITE);
    const { url } = await shown(session, { kind: 'file', path: 'site/index.html' });
    expect(url).toMatch(/^http:\/\/previews\.ports\.localhost:8080\/v\/[\w-]+\/index\.html$/);
    const { status, headers, text } = await visit(url);
    expect(status).toBe(200);
    expect(text).toMatch(/^<!doctype html><script>.*<title>Site<\/title>/s);
    expect(headers).toMatchObject({
      'content-type': 'text/html; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'private, no-store',
    });
    expect(headers['set-cookie']).toBeUndefined();
    const policy = String(headers['content-security-policy']);
    expect(policy).toContain('sandbox allow-scripts allow-forms allow-popups allow-downloads');
    expect(policy).not.toContain('allow-same-origin');
    expect(policy).not.toContain('allow-top-navigation');
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("connect-src 'none'");
    expect(policy).toContain("form-action 'none'");
    expect(policy).toMatch(/frame-ancestors http:\/\/[^ ;*]+;/);
    expect((await visit(url, { method: 'POST' })).status).toBe(405);
    expect((await visit(url, { method: 'HEAD' })).body).toHaveLength(0);
  });

  it('gets what is in its folder, and nothing above, hidden or of another type', async () => {
    const { session } = await start(SITE);
    const { folder } = await shown(session, { kind: 'file', path: 'site/index.html' });
    const style = await visit(`${folder}css/a.css`);
    expect(style).toMatchObject({ status: 200, text: 'body { color: teal }' });
    expect(style.headers['content-type']).toBe('text/css; charset=utf-8');
    const refused = ['.env', 'notes.zip', '..%2Fsecret.txt', '%2e%2e%2fsecret.txt', 'gone.css', '%', ''];
    for (const name of refused) expect([name, (await visit(folder + name)).status]).toEqual([name, 404]);
  });

  it('opens one picture alone', async () => {
    const { session } = await start(SITE);
    const { url, folder } = await shown(session, { kind: 'file', path: 'drawing.svg' });
    const { status, headers } = await visit(url);
    expect([status, headers['content-type']]).toEqual([200, 'image/svg+xml']);
    expect(headers['content-security-policy']).toContain('sandbox');
    expect((await visit(`${folder}secret.txt`)).status).toBe(404);
    expect((await preview(session, { kind: 'file', path: 'secret.txt' })).status).toBe(400);
  });

  it('sends a part of a film', async () => {
    const { session } = await start(SITE);
    const { folder } = await shown(session, { kind: 'file', path: 'site/index.html' });
    const part = await visit(`${folder}clip.mp4`, { headers: { range: 'bytes=12-14' } });
    expect([part.status, part.text, part.headers['content-range']]).toEqual([206, '012', 'bytes 12-14/22']);
  });

  it('shows what was kept, with what was kept beside it', async () => {
    const { session, turn } = await start();
    await turn('/write outputs/web/index.html <link rel="stylesheet" href="a.css">');
    await turn('/write outputs/web/a.css body{}');
    await turn('/write outputs/other.css p{}');
    await until(async () => (await outputs(session)).artifacts.length === 3, 'the artifacts');
    const page = (await outputs(session)).artifacts.find(({ path }) => path.endsWith('index.html'));
    const { url, folder } = await shown(session, { kind: 'artifact', artifactId: page?.id });
    expect((await visit(url)).status).toBe(200);
    expect((await visit(`${folder}a.css`)).text.trim()).toBe('body{}');
    expect((await visit(`${folder}..%2Fother.css`)).status).toBe(404);
    await member.call('DELETE', at(session, `artifacts/${page?.id ?? ''}`));
    expect((await visit(url)).status).toBe(404);
  });

  it('takes the network from the settings, at once', async () => {
    const { session } = await start(SITE);
    const { url } = await shown(session, { kind: 'file', path: 'site/index.html' });
    const policy = async () => String((await visit(url)).headers['content-security-policy']);
    expect(await policy()).toContain('https://cdn.jsdelivr.net');
    await set('workspace.previewNetwork', 'closed');
    expect(await policy()).not.toContain('https:');
    await set('workspace.previewNetwork', 'open');
    expect(await policy()).toMatch(/connect-src [^;]*https:/);
    expect((await outputs(session)).previews).toEqual({ hasAddress: true, network: 'open' });
  });
});

describe('the address of a preview', () => {
  it('leads there from a link, for a tab of its own', async () => {
    const { session } = await start(SITE);
    const link = await member.fetch('GET', at(session, 'previews/open?path=site%2Findex.html'));
    expect(link.status).toBe(303);
    expect(link.headers.get('location')).toMatch(new RegExp(`^${ORIGIN}/v/`));
  });

  it('is only made for who may see the file', async () => {
    const { session } = await start(SITE);
    const target = { kind: 'file', path: 'site/index.html' };
    expect((await preview(session, target, member2)).status).toBe(404);
    expect((await preview(session, target, admin)).status).toBe(403);
  });

  it('ends with the sign-in, the membership and the setting', async () => {
    const { session } = await start(SITE);
    const target = { kind: 'file', path: 'site/index.html' };
    const browser = await api.browser('member@example.test');
    const own = (await preview(session, target, browser)).body.url ?? '';
    const { url } = await shown(session, target);
    expect([(await visit(own)).status, (await visit(url)).status]).toEqual([200, 200]);
    await browser.fetch('POST', '/auth/logout');
    // The other sign-in of the same person goes on.
    expect([(await visit(own)).status, (await visit(url)).status]).toEqual([404, 200]);
    await set('workspace.filesEnabled', false);
    expect((await visit(url)).status).toBe(404);
  });

  it('is good for nothing else', async () => {
    const { url } = await shown((await start(SITE)).session, { kind: 'file', path: 'site/index.html' });
    const token = new URL(url).pathname.split('/')[2] ?? '';
    expect((await visit(`${ORIGIN}/v/${token.slice(0, -2)}AA/index.html`)).status).toBe(404);
    for (const path of ['/', '/api/v1/me', '/healthz', '/auth/login']) {
      expect((await visit(`${ORIGIN}${path}`)).status).toBe(404);
    }
    const asked = await fetch(`${api.url}/api/v1/me`, { headers: { authorization: `Bearer ${token}` } });
    expect(asked.status).toBe(401);
  });
});

describe('without an address for pages', () => {
  it('says so, and the browser shows the page itself', async () => {
    const other = await startTestApi();
    cleanups.push(() => other.close());
    const browser = await other.browser('member@example.test');
    const session = await other.createSession(browser);
    const answer = await browser.get<SessionOutputs>(at(session, 'outputs'));
    expect(answer.body.previews).toEqual({ hasAddress: false, network: 'media' });
  });
});

describe('a part of a file', () => {
  it('comes from the machine and from what was kept', async () => {
    const { session, turn } = await start({ 'long.txt': 'x'.repeat(3_000_000) + 'end' });
    const file = await member.fetch('GET', at(session, 'workspace/file?path=long.txt'), undefined, {
      range: 'bytes=-3',
    });
    expect([file.status, await file.text()]).toEqual([206, 'end']);
    await turn('/write outputs/a.txt 0123456789');
    const [artifact] = (await outputs(session)).artifacts;
    const kept = (range: string) =>
      member.fetch('GET', at(session, `artifacts/${artifact?.id ?? ''}`), undefined, { range });
    const part = await kept('bytes=2-4');
    expect([part.status, await part.text()]).toEqual([206, '234']);
    expect((await kept('bytes=900-')).status).toBe(416);
  });
});
