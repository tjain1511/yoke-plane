import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type {
  CreatedApiToken,
  ErrorEnvelope,
  GitHostKind,
  Message,
  RepositoryAction,
  RepositoryOperation,
  RepositoryOutcome,
  RepositoryRemoval,
  Session,
  SessionRepository,
  SessionRepositoryView,
} from '@yoke/contracts';
import { type GitHostFixture, startGitHostFixture } from '@yoke/testing/git-host';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import {
  bootMachine,
  currentMachine,
  moveMachine,
  notifyMachine,
  RawRuntime,
  startRuntime,
} from '../testing/runtime.ts';

// From a cloned repository to a pull request, through the real api, runtime and git, against a host that
// answers like GitHub and like GitLab.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORG = '/api/v1/orgs/acme';
const NAMES: Record<GitHostKind, string> = { github: 'pull request', gitlab: 'merge request' };

let host: GitHostFixture;
let api: TestApi;
let member: TestBrowser;
let viewer: TestBrowser;
let admin: TestBrowser;
let count = 0;
let fullName = '';
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  host = await startGitHostFixture();
  host.addPerson('ada', 'Ada L.');
  api = await startTestApi({ env: { YOKE_GITHUB_URL: host.url, YOKE_GITLAB_URL: host.url } });
  member = await api.browser('member@example.test');
  viewer = await api.browser('viewer@example.test');
  admin = await api.browser('admin@example.test');
  for (const [kind, token] of [
    ['github', host.addPersonalToken({ login: 'ada' })],
    ['gitlab', host.addGitLabToken({ login: 'ada' })],
  ]) {
    expect((await member.post(`${ORG}/git/accounts`, { host: kind, token })).status).toBe(201);
  }
});
beforeEach(async () => {
  fullName = `acme/work-${String(++count)}`;
  await host.addRepository({ fullName, private: true, files: { 'a.txt': 'one\n' }, writers: ['ada'] });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(async () => {
  await api.close();
  await host.close();
});

const at = (sessionId: string, path = '') => `${ORG}/sessions/${sessionId}/repository${path}`;
const viewOf = async (sessionId: string) => (await member.get<SessionRepositoryView>(at(sessionId))).body;
const refusal = ({ status, body }: { status: number; body: unknown }) => {
  const { code, details } = (body as ErrorEnvelope).error;
  return [status, code, details?.['problem'] ?? details?.['reason']];
};

async function boot(sessionId: string) {
  const { token } = await bootMachine(api, sessionId);
  const client = await startRuntime(api, token);
  cleanups.push(client.stop);
  await until(async () => (await currentMachine(api, sessionId)).status === 'running', 'machine to run');
  return client;
}
const say = async (sessionId: string, body: string) => {
  const { turnId } = await api.post(member, sessionId, body);
  await notifyMachine(api, await currentMachine(api, sessionId));
  return turnId;
};
const statusOf = async (turnId: string) =>
  (await api.db.owner.selectFrom('turns').select('status').where('id', '=', turnId).executeTakeFirstOrThrow())
    .status;
async function run(sessionId: string, body: string) {
  const turnId = await say(sessionId, body);
  await until(async () => (await statusOf(turnId)) === 'completed', 'the turn to end', 40_000);
}
async function start(kind: GitHostKind = 'github', title = 'Fix the login') {
  const session = await api.createSession(member, { title, repository: { host: kind, fullName } });
  const { workdir, stop, logs } = await boot(session.id);
  await run(session.id, 'hello');
  return { sessionId: session.id, directory: join(workdir, fullName.split('/')[1] ?? ''), stop, logs };
}
const ask = (sessionId: string, action: RepositoryAction, by = member) =>
  by.post<RepositoryOperation>(at(sessionId, '/operations'), action);
async function perform(sessionId: string, action: RepositoryAction): Promise<RepositoryOutcome> {
  const { status, body } = await ask(sessionId, action);
  expect(status, JSON.stringify(body)).toBe(202);
  expect(body).toMatchObject({ action, outcome: null });
  return until(
    async () =>
      (await member.get<RepositoryOperation>(at(sessionId, `/operations/${body.id}`))).body.outcome ??
      undefined,
    'the machine to answer',
    20_000,
  );
}
const open = (sessionId: string, text: object = { title: 'Fix the login', body: 'Now it works.' }) =>
  member.post<SessionRepositoryView>(at(sessionId, '/pull-request'), text);
const events = async (sessionId: string, prefix = 'repository.') =>
  (
    await api.db.owner
      .selectFrom('events')
      .select(['type', 'payload'])
      .where('session_id', '=', sessionId)
      .orderBy('seq')
      .execute()
  ).flatMap(({ type, payload }) =>
    type.startsWith(prefix) ? [payload as { type: string; [key: string]: unknown }] : [],
  );

describe.each<GitHostKind>(['github', 'gitlab'])('a session in a repository at %s', (kind) => {
  it('goes from changes to a commit, a push and a pull request', async () => {
    const { sessionId, directory } = await start(kind);
    const branch = `yoke/${sessionId.slice(-8)}-fix-the-login`;
    const clean = await viewOf(sessionId);
    expect(clean).toMatchObject({
      repository: { branch, baseBranch: 'main', workBranch: branch, pullRequest: null },
      // Nothing was changed since the clone.
      changes: null,
      pullRequestName: NAMES[kind],
      suggestion: { commitMessage: 'Fix the login', pullRequest: { title: 'Fix the login', draft: true } },
    });
    expect(clean.suggestion.pullRequest.body).toContain(`http://127.0.0.1:5173/o/acme/sessions/${sessionId}`);

    await writeFile(join(directory, 'a.txt'), 'one\ntwo\n');
    await mkdir(join(directory, 'new'));
    await writeFile(join(directory, 'new', 'b.txt'), 'b\n');
    // After a turn the report comes by itself.
    await run(sessionId, 'hello');
    expect((await viewOf(sessionId)).changes).toMatchObject({
      counts: { files: 2, additions: 2, deletions: 0, uncommitted: 2, unpushed: 0 },
      files: [
        { path: 'a.txt', change: 'modified' },
        { path: 'new/b.txt', change: 'added' },
      ],
    });
    expect(await perform(sessionId, { kind: 'diff', path: 'a.txt' })).toMatchObject({
      ok: true,
      diff: { path: 'a.txt', text: expect.stringContaining('+two') as string },
    });

    expect(refusal(await open(sessionId))).toEqual([409, 'repository_not_ready', 'nothing_to_push']);
    const committed = await perform(sessionId, { kind: 'commit', message: 'Fix the login\n\nTwice.' });
    expect(committed).toMatchObject({
      ok: true,
      commit: { subject: 'Fix the login' },
      changes: { counts: { uncommitted: 0, ahead: 1 } },
    });
    expect(refusal(await open(sessionId))).toEqual([409, 'repository_not_ready', 'nothing_to_push']);
    expect(await perform(sessionId, { kind: 'commit', message: 'Again' })).toMatchObject({
      ok: false,
      problem: 'nothing_to_commit',
    });
    expect(await perform(sessionId, { kind: 'push' })).toMatchObject({
      ok: true,
      pushed: 1,
      changes: { branch, base: 'main', published: true, counts: { unpushed: 0 } },
    });
    expect(host.git(fullName, 'show', `${branch}:new/b.txt`)).toBe('b');
    expect(host.git(fullName, 'log', '-1', '--format=%an %ae', branch)).toMatch(
      /^Ada L\. \d+[+-]ada@users\.noreply\./,
    );
    expect(host.git(fullName, 'log', '--format=%s', 'main')).not.toContain('Fix the login');

    const opened = await open(sessionId);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const pullRequest = { number: 1, state: 'open', draft: true, head: branch, base: 'main' };
    expect(opened.body.repository.pullRequest).toMatchObject(pullRequest);
    expect(host.pullRequests(fullName)).toMatchObject([{ head: branch, base: 'main', author: 'ada' }]);
    // Asked again, there is still one.
    expect((await open(sessionId)).body.repository.pullRequest).toMatchObject(pullRequest);
    expect(host.pullRequests(fullName)).toHaveLength(1);

    const list = await member.get<{ items: Session[] }>(`${ORG}/sessions`);
    expect(list.body.items.find(({ id }) => id === sessionId)?.repository?.pullRequest).toMatchObject(
      pullRequest,
    );
    // A clone of more than a second also says how far it is.
    const news = (await events(sessionId)).filter(({ type }) => type !== 'repository.progress');
    expect(news.map(({ type }) => type)).toEqual([
      'repository.status',
      'repository.status',
      'repository.changes',
      'repository.committed',
      'repository.changes',
      'repository.pushed',
      'repository.changes',
      'repository.pull_request',
    ]);
    const audit = (await api.audit()).filter(({ action }) => action.startsWith('repository.'));
    expect(audit.slice(-4).map(({ action, outcome }) => [action, outcome])).toEqual([
      ['repository.commit', 'ok'],
      ['repository.commit', 'failed'],
      ['repository.push', 'ok'],
      ['repository.pull_request', 'ok'],
    ]);
    // What was written in the message and the files stays out of the audit log.
    expect(JSON.stringify(audit)).not.toMatch(/Twice|two/);
  });

  it('shows how the pull request stands', async () => {
    const { sessionId, directory } = await start(kind);
    await writeFile(join(directory, 'a.txt'), 'two\n');
    await perform(sessionId, { kind: 'commit', message: 'Two' });
    await perform(sessionId, { kind: 'push' });
    await open(sessionId, { title: 'Two', body: '', draft: false });
    const refresh = async () =>
      (await member.post<SessionRepositoryView>(at(sessionId, '/pull-request/refresh'))).body.repository
        .pullRequest;
    host.changePullRequest(fullName, 1, { checks: 'failing' });
    // The host was asked a moment ago.
    expect(await refresh()).toMatchObject({ draft: false, checks: null });
    api.clock.advance(11);
    expect(await refresh()).toMatchObject({ state: 'open', checks: 'failing' });

    // After a push the platform looks by itself.
    host.changePullRequest(fullName, 1, { checks: 'pending' });
    await writeFile(join(directory, 'a.txt'), 'three\n');
    await perform(sessionId, { kind: 'commit', message: 'Three' });
    await perform(sessionId, { kind: 'push' });
    await until(
      async () => (await viewOf(sessionId)).repository.pullRequest?.checks === 'pending',
      'the checks to start over',
    );

    host.changePullRequest(fullName, 1, { state: 'merged', checks: 'passing' });
    api.clock.advance(11);
    expect(await refresh()).toMatchObject({ state: 'merged' });
    const seen = await events(sessionId, 'repository.pull_request');
    expect(seen.map(({ before }) => before)).toEqual([null, 'open', 'open', 'open']);

    // The work goes on, in another one.
    await writeFile(join(directory, 'a.txt'), 'four\n');
    await perform(sessionId, { kind: 'commit', message: 'Four' });
    await perform(sessionId, { kind: 'push' });
    expect((await open(sessionId)).body.repository.pullRequest).toMatchObject({ number: 2, state: 'open' });
  });
});

it('shows what the agent committed and pushed itself', async () => {
  const { sessionId, directory } = await start();
  const git = (...args: string[]) => promisify(execFile)('git', args, { cwd: directory });
  await writeFile(join(directory, 'a.txt'), 'agent\n');
  await git('commit', '-qam', 'By the agent');
  await git('push', '-q', '-u', 'origin', 'HEAD');
  await run(sessionId, 'hello');
  expect((await viewOf(sessionId)).changes).toMatchObject({
    published: true,
    counts: { ahead: 1, unpushed: 0, uncommitted: 0 },
    commits: [{ subject: 'By the agent' }],
  });
  expect((await open(sessionId)).status).toBe(200);
});

it.each<GitHostKind>(['github', 'gitlab'])(
  'lets the agent push and open the %s request itself',
  async (kind) => {
    const { sessionId } = await start(kind);
    const branch = `yoke/${sessionId.slice(-8)}-fix-the-login`;
    const create =
      kind === 'github' ? 'gh pr create -t Agent -b Done' : 'glab mr create -t Agent -d Done --yes';
    const answers = async (command: string) => {
      await run(sessionId, `/shell ${command}`);
      const { body } = await member.get<{ items: Message[] }>(`${ORG}/sessions/${sessionId}/messages`);
      return body.items.filter(({ role }) => role === 'assistant').at(-1)?.body ?? '';
    };
    expect(await answers('echo x > b.txt; git add .; git commit -qm "Add b"')).toBe('');
    expect(await answers(create)).toContain(`push the branch ${branch} first`);
    expect(await answers(`git push -q -u origin HEAD && ${create}`)).toMatch(
      /Opened the draft .* #1: (Draft: )?Agent/,
    );
    expect(host.pullRequests(fullName)).toMatchObject([
      {
        // A draft at GitLab is one by its title.
        title: kind === 'gitlab' ? 'Draft: Agent' : 'Agent',
        ...{ body: 'Done', head: branch, base: 'main', author: 'ada' },
      },
    ]);
    // The person sees the same one, and opening it again opens no second.
    const { repository, changes } = await viewOf(sessionId);
    expect(repository.pullRequest).toMatchObject({ number: 1, state: 'open', head: branch });
    expect(changes).toMatchObject({ published: true, counts: { ahead: 1, unpushed: 0 } });
    expect((await open(sessionId)).status).toBe(200);
    expect(await answers(create)).toContain('is open already');
    expect(host.pullRequests(fullName)).toHaveLength(1);
    host.changePullRequest(fullName, 1, { state: 'merged' });
    expect(await answers(kind === 'github' ? 'gh pr view' : 'glab mr view')).toContain('merged');

    const audit = (await api.audit()).filter(({ action }) => action === 'repository.pull_request');
    expect(audit.at(-1)).toMatchObject({ outcome: 'ok', detail: { by: 'agent', number: 1, created: true } });
  },
);

it('refuses while the agent works, without a machine, and for everybody but the owner', async () => {
  const { sessionId, stop } = await start();
  for (const browser of [viewer, admin]) {
    const { status } = await ask(sessionId, { kind: 'push' }, browser);
    expect([403, 404]).toContain(status);
    const text = { title: 'x', body: '' };
    expect([403, 404]).toContain((await browser.post(at(sessionId, '/pull-request'), text)).status);
    expect([403, 404]).toContain((await browser.post(at(sessionId, '/pull-request/refresh'))).status);
  }
  // An admin reads the session and the list of changes, but not what is in the files.
  const { body: diff } = await ask(sessionId, { kind: 'diff', path: 'a.txt' });
  expect((await admin.get(at(sessionId))).status).toBe(200);
  expect((await member.get(at(sessionId, `/operations/${diff.id}`))).status).toBe(200);
  expect((await admin.get(at(sessionId, `/operations/${diff.id}`))).status).toBe(404);
  const { body: token } = await member.post<CreatedApiToken>('/api/v1/me/tokens', {
    organizationId: api.acme.organizationId,
    name: 'reads',
    scopes: ['session.read_own'],
  });
  const program = api.program(token.token);
  expect((await program.get(at(sessionId))).status).toBe(200);
  expect((await ask(sessionId, { kind: 'refresh' }, program)).status).toBe(403);

  const turnId = await say(sessionId, '/slow 4');
  for (const action of [{ kind: 'commit', message: 'x' }, { kind: 'push' }] as const) {
    expect(refusal(await ask(sessionId, action)).slice(0, 2)).toEqual([409, 'session_busy']);
  }
  // Looking is fine.
  expect(await perform(sessionId, { kind: 'refresh' })).toMatchObject({ ok: true });
  await until(async () => (await statusOf(turnId)) === 'completed', 'the turn to end');

  await stop();
  await moveMachine(api, await currentMachine(api, sessionId), ['end', 'gone']);
  expect(refusal(await ask(sessionId, { kind: 'push' })).slice(0, 2)).toEqual([409, 'machine_not_running']);
  await boot(sessionId);
  expect(refusal(await ask(sessionId, { kind: 'push' }))).toEqual([
    409,
    'repository_not_ready',
    'not_cloned',
  ]);
  const plain = await api.createSession(member);
  expect((await member.get(at(plain.id))).status).toBe(404);
});

it('says so when the machine does not answer, and takes a late answer', async () => {
  const session = await api.createSession(member, { repository: { fullName } });
  const { token, machine } = await bootMachine(api, session.id);
  const raw = await RawRuntime.connect(api, token);
  cleanups.push(() => {
    raw.drop();
  });
  await raw.next('welcome');
  await until(async () => (await currentMachine(api, session.id)).status === 'running', 'machine to run');
  await api.db.owner
    .updateTable('session_repositories')
    .set({ status: 'ready', generation: machine.generation })
    .where('session_id', '=', session.id)
    .execute();
  const { body: asked } = await ask(session.id, { kind: 'push' });
  const request = await raw.next('repository.request');
  expect(request).toMatchObject({ requestId: asked.id, action: { kind: 'push' } });
  expect(refusal(await ask(session.id, { kind: 'commit', message: 'x' }))).toEqual([
    409,
    'repository_not_ready',
    'busy',
  ]);
  api.clock.advance(300);
  const get = async () =>
    (await member.get<RepositoryOperation>(at(session.id, `/operations/${asked.id}`))).body.outcome;
  expect(await get()).toMatchObject({ ok: false, problem: 'timed_out' });
  const outcome = { ok: false, problem: 'push_rejected', error: 'somebody pushed' } as const;
  raw.send({ type: 'repository.result', requestId: asked.id, outcome });
  await until(async () => (await get())?.ok === false && (await get()), 'the late answer');
  await until(async () => JSON.stringify(await get()).includes('push_rejected'), 'the late answer');
  // A second answer changes nothing.
  raw.send({ type: 'repository.result', requestId: asked.id, outcome: { ...outcome, problem: 'failed' } });
  expect(raw.all('repository.request')).toHaveLength(1);
  expect(await get()).toEqual(outcome);
});

it('follows the settings for branches, authors and drafts', async () => {
  const change = async (values: Record<string, unknown>) => {
    const changes = Object.entries(values).map(([key, value]) => ({ key, value }));
    const { status } = await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes });
    expect(status).toBe(200);
  };
  await change({
    'git.branchPattern': 'agents/{id}',
    'git.commitName': 'Acme agents',
    'git.commitEmail': 'agents@acme.test',
    'git.draftPullRequests': false,
  });
  const { sessionId, directory } = await start();
  await writeFile(join(directory, 'a.txt'), 'two\n');
  await perform(sessionId, { kind: 'commit', message: 'Two' });
  await perform(sessionId, { kind: 'push' });
  const branch = `agents/${sessionId.slice(-8)}`;
  expect(host.git(fullName, 'log', '-1', '--format=%an <%ae>', branch)).toBe(
    'Acme agents <agents@acme.test>',
  );
  expect((await open(sessionId)).body.repository.pullRequest).toMatchObject({ draft: false });

  await change({ 'git.branchPerSession': false });
  const second = await start();
  await writeFile(join(second.directory, 'a.txt'), 'two\n');
  expect(await perform(second.sessionId, { kind: 'commit', message: 'Two' })).toMatchObject({
    ok: false,
    problem: 'no_work_branch',
  });
  // An account whose owner is not allowed any more pushes nothing.
  await change({ 'git.allowedOwners': ['github/globex'] });
  expect((await ask(sessionId, { kind: 'push' })).status).toBe(422);
  expect((await open(sessionId)).status).toBe(200); // It is open already.
  await change({ 'git.allowedOwners': [], 'git.branchPerSession': true });
});

it('says why the host opens no pull request, and can be asked again', async () => {
  const { sessionId, directory } = await start();
  await writeFile(join(directory, 'a.txt'), 'two\n');
  await perform(sessionId, { kind: 'commit', message: 'Two' });
  await perform(sessionId, { kind: 'push' });
  host.setAccess(fullName, 'ada', 'none');
  const refused = await open(sessionId);
  expect(refusal(refused).slice(0, 2)).toEqual([422, 'git_host_failed']);
  host.setAccess(fullName, 'ada', 'write');
  expect((await open(sessionId)).status).toBe(200);
  const audit = (await api.audit()).filter(({ action }) => action === 'repository.pull_request');
  expect(audit.slice(-2).map(({ outcome }) => outcome)).toEqual(['failed', 'ok']);
});

it('keeps the work in several repositories of a session apart', async () => {
  const second = `${fullName}-api`;
  await host.addRepository({
    fullName: second,
    private: true,
    files: { 'b.txt': 'one\n' },
    writers: ['ada'],
  });
  const session = await api.createSession(member, { repositories: [{ fullName }, { fullName: second }] });
  const { workdir } = await boot(session.id);
  await run(session.id, 'hello');
  const [first, other] = session.repositories?.map(({ id = '' }) => id) ?? [];
  const of = (path: string, repositoryId = other) =>
    `${at(session.id, path)}?repositoryId=${repositoryId ?? ''}`;
  await writeFile(join(workdir, second.split('/')[1] ?? '', 'b.txt'), 'two\n');
  await run(session.id, 'hello');
  const view = async (repositoryId = other) =>
    (await member.get<SessionRepositoryView>(of('', repositoryId))).body;
  expect(await view(first)).toMatchObject({ access: 'selected', repository: { fullName }, changes: null });
  expect(await view()).toMatchObject({ repository: { fullName: second }, changes: { counts: { files: 1 } } });
  // Without a name it is about the first.
  expect((await viewOf(session.id)).repository.fullName).toBe(fullName);
  expect((await member.get(of('', session.id))).status).toBe(404);

  const act = async (action: RepositoryAction) => {
    const { body } = await member.post<RepositoryOperation>(of('/operations'), action);
    expect(body.repositoryId).toBe(other);
    return until(
      async () =>
        (await member.get<RepositoryOperation>(at(session.id, `/operations/${body.id}`))).body.outcome ??
        undefined,
      'the machine to answer',
      20_000,
    );
  };
  expect(await act({ kind: 'commit', message: 'Two' })).toMatchObject({ ok: true });
  expect(await act({ kind: 'push' })).toMatchObject({ ok: true, pushed: 1 });
  const opened = await member.post<SessionRepositoryView>(of('/pull-request'), { title: 'Two', body: '' });
  expect(opened.body.repository.pullRequest).toMatchObject({ title: 'Two', state: 'open' });
  expect((await view(first)).repository.pullRequest).toBeNull();
  expect(await events(session.id, 'repository.pull_request')).toMatchObject([
    { repository: { id: other, fullName: second } },
  ]);
});

it('gets another repository and loses one while it is open', async () => {
  const other = `${fullName}-too`;
  await host.addRepository({ fullName: other, private: true, files: { 'b.txt': 'two\n' }, writers: ['ada'] });
  const { sessionId, directory } = await start();
  const path = `${ORG}/sessions/${sessionId}/repositories`;
  const session = async () => (await member.get<Session>(`${ORG}/sessions/${sessionId}`)).body;
  const add = (body: object, by = member) => by.post<SessionRepository>(path, body);
  const remove = (of: string) => member.call<RepositoryRemoval>('DELETE', `${path}/${of}`);

  const added = await add({ fullName: other });
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  expect(added.body).toMatchObject({ fullName: other, status: 'pending' });
  const { id = '' } = added.body;
  await until(
    async () => (await session()).repositories?.find((one) => one.id === id)?.status === 'ready',
    'the machine to clone it',
    20_000,
  );
  expect(await readFile(`${directory}-too/b.txt`, 'utf8')).toBe('two\n');
  const news = (await events(sessionId)).filter(({ type }) => type !== 'repository.progress');
  expect(news.slice(-3)).toMatchObject([
    { type: 'repository.added', repository: { fullName: other } },
    { type: 'repository.status', change: 'cloning', turnId: null },
    { type: 'repository.status', change: 'cloned', turnId: null, repository: { id } },
  ]);

  // Each once, only by the owner, and by the rules for a new session.
  expect(refusal(await add({ fullName: other.toUpperCase() }))).toEqual([
    400,
    'validation_failed',
    undefined,
  ]);
  expect((await add({ fullName: 'acme/else' }, admin)).status).toBe(403);
  expect(
    (await member.post(`${at(sessionId, '/operations')}?repositoryId=${id}`, { kind: 'clone' })).status,
  ).toBe(409);

  const git = (cwd: string) => promisify(execFile)('git', ['fetch', '-q', 'origin'], { cwd });
  await git(`${directory}-too`);
  const removed = await remove(id);
  expect(removed.body.operation).toMatchObject({ action: { kind: 'forget', deleteFiles: false } });
  expect((await session()).repositories?.map((one) => one.fullName)).toEqual([fullName]);
  // Its files are there, and git gets nothing for it any more.
  expect(await readFile(`${directory}-too/b.txt`, 'utf8')).toBe('two\n');
  await expect(git(`${directory}-too`)).rejects.toThrow();
  expect((await member.get(`${at(sessionId)}?repositoryId=${id}`)).status).toBe(404);
  expect((await remove(id)).status).toBe(404);

  // It can come back, and its files can go with it.
  const again = (await add({ fullName: other })).body.id ?? '';
  await until(
    async () => (await session()).repositories?.find((one) => one.id === again)?.status === 'ready',
    'the machine to clone it again',
    20_000,
  );
  const last = await remove(`${again}?files=delete`);
  const operation = last.body.operation?.id ?? '';
  await until(
    async () =>
      (await member.get<RepositoryOperation>(at(sessionId, `/operations/${operation}`))).body.outcome?.ok,
    'the files to be deleted',
  );
  expect(existsSync(`${directory}-too-2`)).toBe(false);
});

it('leaves a clone to the next turn when the machine cannot do it alone, or is not there', async () => {
  const session = await api.createSession(member, { title: 'Later' });
  const path = `${ORG}/sessions/${session.id}/repositories`;
  expect((await member.post(path, { fullName })).status).toBe(201);
  const [held] = (await member.get<Session>(`${ORG}/sessions/${session.id}`)).body.repositories ?? [];
  expect(held).toMatchObject({ fullName, status: 'pending' });
  const refused = await member.call('DELETE', `${path}/${held?.id ?? ''}?files=delete`);
  expect(refusal(refused)).toEqual([409, 'machine_not_running', undefined]);
  const { workdir } = await boot(session.id);
  await run(session.id, 'hello');
  expect(await readFile(join(workdir, fullName.split('/')[1] ?? '', 'a.txt'), 'utf8')).toBe('one\n');
});

it('tells how far a clone is, as long as it goes on', async () => {
  const session = await api.createSession(member);
  const { token } = await bootMachine(api, session.id);
  const raw = await RawRuntime.connect(api, token, { repositories: true });
  cleanups.push(() => {
    raw.drop();
  });
  await raw.next('welcome');
  await until(async () => (await currentMachine(api, session.id)).status === 'running', 'machine to run');
  const added = await member.post<SessionRepository>(`${ORG}/sessions/${session.id}/repositories`, {
    fullName,
  });
  const repositoryId = added.body.id ?? '';
  const { requestId } = await raw.next('repository.request');
  const far = (percent: number) => {
    raw.send({ type: 'repository.progress', repositoryId, phase: 'history', percent });
  };
  far(40);
  raw.send({
    ...{ type: 'repository.result', requestId },
    outcome: { ok: false, problem: 'unreachable', error: 'gone' },
  });
  // It is over, so this is no news.
  far(80);
  raw.send({ type: 'repository.progress', repositoryId: session.id, phase: 'files', percent: null });
  // Another try. What it says comes after all of the above.
  await until(async () => (await events(session.id)).at(-1)?.['change'] === 'failed', 'the clone to fail');
  await member.post(`${at(session.id, '/operations')}?repositoryId=${repositoryId}`, { kind: 'clone' });
  await raw.next('repository.request', 2);
  far(10);
  const seen = () => events(session.id, 'repository.progress');
  await until(async () => (await seen()).some((one) => one['percent'] === 10), 'the second try');
  expect(await seen()).toMatchObject([
    { turnId: null, repositoryId, phase: 'history', percent: 40 },
    { percent: 10 },
  ]);
});
