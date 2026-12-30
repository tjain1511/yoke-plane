import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type {
  Artifact,
  ArtifactReply,
  ErrorEnvelope,
  RuntimeFrame,
  Session,
  SessionOutputs,
  SettingKey,
  WorkspaceAnswer,
} from '@yoke/contracts';
import { FILE_CHUNK_BYTES } from '@yoke/contracts';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, moveMachine, notifyMachine, RawRuntime, startRuntime } from '../testing/runtime.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORG = '/api/v1/orgs/acme';
let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
const cleanups: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  api = await startTestApi();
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

async function set(...changes: { key: SettingKey; value?: unknown }[]): Promise<void> {
  const answer = await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes });
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
}

/** A session of the member with the real runtime and the fake harness. */
async function start(through: TestApi = api) {
  const session = await api.createSession(member);
  const { machine, token } = await bootMachine(api, session.id);
  const { workdir, stop } = await startRuntime(through, token);
  cleanups.push(stop);
  await until(async () => (await outputs(session)).files.available, 'the machine to answer');
  const put = async (path: string, content: string | Buffer) => {
    await mkdir(dirname(join(workdir, path)), { recursive: true });
    await writeFile(join(workdir, path), content);
  };
  const turn = async (text: string) => {
    const { turnId } = await api.post(member, session.id, text);
    await notifyMachine(api, machine);
    await until(async () => {
      const turns = api.db.owner.selectFrom('turns').select('status').where('id', '=', turnId);
      return (await turns.executeTakeFirst())?.status === 'completed';
    }, 'the end of the turn');
  };
  return { session, machine, put, turn, workdir };
}
const at = (session: Pick<Session, 'id'>, rest: string) => `${ORG}/sessions/${session.id}/${rest}`;
const outputs = async (session: Session, browser = member) =>
  (await browser.get<SessionOutputs>(at(session, 'outputs'))).body;
const ask = <T = WorkspaceAnswer>(session: Session, query: object, browser = member) =>
  browser.post<T>(at(session, 'workspace/query'), query);
const refused = async (session: Session, query: object, browser = member) => {
  const { status, body } = await ask<ErrorEnvelope>(session, query, browser);
  const { problem } = (body.error.details ?? {}) as { problem?: string };
  return [status, body.error.code, ...(problem === undefined ? [] : [problem])].join(' ');
};
const audited = async (action: string) => (await api.audit()).filter((entry) => entry.action === action);

describe('questions about the files', () => {
  it('answers from the machine, also through another process', async () => {
    const other = await startTestApi({ replicaOf: api });
    cleanups.push(() => other.close());
    const { session, put } = await start(other);
    await put('src/app.ts', 'export {};\n');
    const { status, body } = await ask(session, { kind: 'list', path: '' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ kind: 'list', entries: [{ name: 'src', kind: 'directory' }] });
    const file = await ask<{ data: string }>(session, { kind: 'file', path: 'src/app.ts' });
    expect(Buffer.from(file.body.data, 'base64').toString()).toBe('export {};\n');
    expect(await refused(session, { kind: 'file', path: 'gone' })).toBe('422 workspace_failed not_found');
    expect(await refused(session, { kind: 'file', path: '../x' })).toBe('400 validation_failed');
    expect(await refused(session, { kind: 'list', path: '.yoke' })).toBe('422 workspace_failed not_allowed');
    // Nothing of an answer stays behind.
    const left = await api.db.owner.selectFrom('workspace_requests').select('id').execute();
    expect(left).toEqual([]);
  });

  it('is for the owner of the session alone', async () => {
    const { session } = await start();
    expect(await refused(session, { kind: 'overview' }, member2)).toBe('404 not_found');
    expect(await refused(session, { kind: 'overview' }, admin)).toBe('403 forbidden');
    expect((await outputs(session, admin)).files).toMatchObject({ available: false, reason: 'not_owner' });
    const download = await admin.fetch('GET', at(session, 'workspace/file?path=a'));
    expect(download.status).toBe(403);
  });

  it('can be turned off, and shows the beginning of a large file', async () => {
    const { session, put } = await start();
    await put('large.txt', 'x'.repeat(3_000));
    await set(
      { key: 'workspace.maxViewBytes', value: 1_024 },
      { key: 'workspace.maxDownloadBytes', value: 2_048 },
    );
    const file = await ask<{ data: string; bytes: number }>(session, { kind: 'file', path: 'large.txt' });
    expect([Buffer.from(file.body.data, 'base64').length, file.body.bytes]).toEqual([1_024, 3_000]);
    const further = { kind: 'file', path: 'large.txt', offset: 1_024 };
    expect(await refused(session, further)).toBe('422 workspace_failed too_large');
    const download = await member.fetch('GET', at(session, 'workspace/file?path=large.txt&download=1'));
    expect(download.status).toBe(422);
    await set({ key: 'workspace.filesEnabled', value: false });
    expect(await refused(session, { kind: 'overview' })).toBe('422 not_allowed_by_policy');
    expect((await outputs(session)).files.reason).toBe('turned_off');
  });

  it('downloads a file in parts, and leaves a trace', async () => {
    const { session, put } = await start();
    const content = Buffer.alloc(FILE_CHUNK_BYTES * 2 + 11, 'abcdefg');
    await put("out/it's ü.bin", content);
    const path = encodeURIComponent("out/it's ü.bin");
    const answer = await member.fetch('GET', at(session, `workspace/file?path=${path}&download=1`));
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-length')).toBe(String(content.length));
    expect(answer.headers.get('content-type')).toBe('application/octet-stream');
    expect(answer.headers.get('content-disposition')).toBe(
      `attachment; filename="file"; filename*=UTF-8''it%27s%20%C3%BC.bin`,
    );
    expect(Buffer.from(await answer.arrayBuffer()).equals(content)).toBe(true);
    expect((await audited('workspace.download')).at(-1)?.detail).toMatchObject({ bytes: content.length });
    // A page is never shown as one.
    await put('page.html', '<script>1</script>');
    const page = await member.fetch('GET', at(session, 'workspace/file?path=page.html'));
    expect(page.headers.get('content-type')).toBe('application/octet-stream');
    expect(page.headers.get('content-disposition')).toContain('attachment');
  });

  it('says why there is no answer', async () => {
    const session = await api.createSession(member);
    expect(await refused(session, { kind: 'overview' })).toBe('409 machine_not_running');
    const { machine, token } = await bootMachine(api, session.id);
    // A runtime from before there were such questions.
    const old = await RawRuntime.connect(api, token);
    cleanups.push(async () => {
      old.drop();
      await Promise.resolve();
    });
    await until(async () => (await outputs(session)).files.reason === 'machine_too_old', 'the old runtime');
    expect(await refused(session, { kind: 'overview' })).toBe('422 workspace_failed too_old');
    await moveMachine(api, { ...machine, status: 'running' }, ['idle_deadline']);
    expect((await outputs(session)).files.reason).toBe('machine_paused');
  });
});

describe('outputs', () => {
  it('keeps what a turn left, and how the repositories are, when the machine is gone', async () => {
    const { session, machine, turn } = await start();
    await turn('/write outputs/report.md # Report');
    const known = await outputs(session);
    expect(known.overview?.repositories).toEqual([]);
    expect(known.overviewAt).not.toBeNull();
    const [report] = known.artifacts;
    expect(known.artifacts).toHaveLength(1);
    expect(report).toMatchObject({ title: 'report.md', path: 'outputs/report.md', fileKind: 'markdown' });
    expect(known.usedBytes).toBe(report?.bytes);
    await moveMachine(api, { ...machine, status: 'running' }, ['idle_deadline']);
    const answer = await member.fetch('GET', at(session, `artifacts/${report?.id ?? ''}?download=1`));
    expect(await answer.text()).toContain('# Report');
    expect(answer.headers.get('content-disposition')).toContain("filename*=UTF-8''report.md");
    expect((await audited('artifact.download')).at(-1)?.detail).toMatchObject({ path: 'outputs/report.md' });
    const events = await api.db.owner
      .selectFrom('events')
      .select('type')
      .where('session_id', '=', session.id)
      .orderBy('seq')
      .execute();
    const types = events.map(({ type }) => type);
    // Whoever looks when the turn is over finds everything.
    expect(types.indexOf('artifact.saved')).toBeGreaterThan(0);
    expect(types.indexOf('artifact.saved')).toBeLessThan(types.indexOf('turn.completed'));
  });

  it('forgets one that its owner deletes, also when the file is still there', async () => {
    const { session, turn } = await start();
    await turn('/write outputs/a.txt first');
    const [first] = (await outputs(session)).artifacts;
    const path = at(session, `artifacts/${first?.id ?? ''}`);
    expect((await admin.call('DELETE', path)).status).toBe(403);
    expect((await member.call('DELETE', path)).status).toBe(204);
    expect((await member.fetch('GET', path)).status).toBe(404);
    expect(
      await api.db.owner
        .selectFrom('artifact_contents')
        .selectAll()
        .where('artifact_id', '=', first?.id ?? '')
        .execute(),
    ).toEqual([]);
    await turn('nothing new');
    expect((await outputs(session)).artifacts).toEqual([]);
    await turn('/write outputs/a.txt second');
    expect((await outputs(session)).artifacts).toMatchObject([{ id: first?.id, path: 'outputs/a.txt' }]);
  });

  it('says that one is deleted only when that is certain', async () => {
    const { session, turn } = await start();
    await turn('/write outputs/a.txt first');
    const [first] = (await outputs(session)).artifacts;
    const path = at(session, `artifacts/${first?.id ?? ''}`);
    // The commit takes a while, and the first one fails.
    await sql`create sequence commits`.execute(api.db.owner);
    await sql`grant usage on sequence commits to public`.execute(api.db.owner);
    await sql`
      create function slow_commit() returns trigger language plpgsql as $$ begin
        perform pg_sleep(0.3);
        if nextval('commits') = 1 then raise exception 'the commit failed'; end if;
        return null;
      end $$`.execute(api.db.owner);
    await sql`
      create constraint trigger slow_commit after update on artifacts
      deferrable initially deferred for each row execute function slow_commit()`.execute(api.db.owner);
    cleanups.push(async () => {
      await sql`drop function slow_commit cascade`.execute(api.db.owner);
      await sql`drop sequence commits`.execute(api.db.owner);
    });
    expect((await member.call('DELETE', path)).status).toBe(500);
    expect((await member.fetch('GET', path)).status).toBe(200);
    expect((await member.call('DELETE', path)).status).toBe(204);
    expect((await member.fetch('GET', path)).status).toBe(404);
  });

  it('keeps nothing when that is turned off', async () => {
    const { session, turn } = await start();
    await set({ key: 'workspace.artifactsEnabled', value: false });
    await turn('/write outputs/a.txt first');
    const { artifacts, limits, overview } = await outputs(session);
    expect([artifacts, limits.enabled, overview?.repositories]).toEqual([[], false, []]);
  });
});

describe('a machine that hands over files', () => {
  async function connect() {
    const session = await api.createSession(member);
    const { token } = await bootMachine(api, session.id);
    const runtime = await RawRuntime.connect(api, token, { workspace: 1 });
    await runtime.next('welcome');
    cleanups.push(async () => {
      runtime.drop();
      await Promise.resolve();
    });
    let replies = 0;
    const say = async (frame: Extract<RuntimeFrame, { type: 'artifact.offer' | 'artifact.part' }>) => {
      runtime.send(frame);
      return (await runtime.next('artifact.reply', ++replies)).reply;
    };
    const requestId = '0193f3a0-0000-7000-8000-000000000001';
    const offer = (content: Buffer, more: object = {}): Promise<ArtifactReply> =>
      say({
        ...{ type: 'artifact.offer', requestId, turnId: null, path: 'outputs/a', title: null },
        ...{ bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'), ...more },
      });
    const part = (offset: number, content: Buffer) =>
      say({ type: 'artifact.part', requestId, offset, data: content.toString('base64') });
    return { session, offer, part };
  }
  const problem = (reply: ArtifactReply) => (reply.ok ? 'none' : reply.problem);

  it('takes the parts in order, and only what was offered', async () => {
    const { session, offer, part } = await connect();
    const content = Buffer.from('some content');
    expect(problem(await part(0, content))).toBe('failed');
    expect(await offer(content)).toEqual({ ok: true, next: 0, artifact: null });
    expect(await part(0, content.subarray(0, 5))).toEqual({ ok: true, next: 5, artifact: null });
    const last = await part(5, content.subarray(5));
    expect(last).toMatchObject({ ok: true, next: null, artifact: { bytes: 12, fileKind: 'text' } });
    // The same file again needs no bytes.
    expect(await offer(content, { title: 'Named' })).toMatchObject({
      next: null,
      artifact: { title: 'Named' },
    });

    const other = Buffer.from('other');
    await offer(other);
    expect(problem(await part(1, other))).toBe('failed');
    await offer(other);
    expect(problem(await part(0, Buffer.from('longer than offered')))).toBe('failed');
    await offer(other);
    expect(problem(await part(0, Buffer.from('OTHER')))).toBe('failed');
    expect((await outputs(session)).artifacts).toMatchObject([{ title: 'Named', bytes: 12 }]);
    expect(await offer(Buffer.alloc(0), { path: 'outputs/empty' })).toMatchObject({ next: null });
  });

  it('gets no more room than the settings give', async () => {
    const { session, offer, part } = await connect();
    await set(
      { key: 'workspace.maxArtifactBytes', value: 2_000 },
      { key: 'workspace.maxArtifactBytesPerSession', value: 3_000 },
    );
    const file = (size: number, letter = 'x') => Buffer.alloc(size, letter);
    expect(problem(await offer(file(2_001)))).toBe('too_large');
    await offer(file(2_000));
    const { artifact } = (await part(0, file(2_000))) as { artifact: Artifact };
    expect(problem(await offer(file(1_001), { path: 'outputs/b' }))).toBe('full');
    // It takes the place of the first, so it fits.
    expect(problem(await offer(file(1_999, 'y')))).toBe('none');
    expect((await outputs(session)).usedBytes).toBe(2_000);
    expect(artifact.bytes).toBe(2_000);
    await set({ key: 'workspace.artifactsEnabled', value: false });
    expect(problem(await offer(file(1)))).toBe('turned_off');
  });
});
