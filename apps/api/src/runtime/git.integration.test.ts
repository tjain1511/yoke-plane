import { execFile } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { GitAccountView, GitConnectStart, Session } from '@yoke/contracts';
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

// A session on a private repository, through the real api, runtime and git, against a host like GitHub.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORG = '/api/v1/orgs/acme';
const APP = { slug: 'yoke', clientId: 'Iv1.yoke', clientSecret: 'synthetic-git-app-secret' };

let host: GitHostFixture;
let api: TestApi;
let member: TestBrowser;
let admin: TestBrowser;
const cleanups: (() => unknown)[] = [];
beforeAll(async () => {
  host = await startGitHostFixture();
  host.addPerson('ada', 'Ada L.');
  const redirectUri = 'http://127.0.0.1:5173/oauth/git/callback';
  host.addApp({ ...APP, redirectUri, installedOn: ['acme/web', 'acme/secret'] });
  await host.addRepository({
    fullName: 'acme/web',
    private: true,
    files: { 'README.md': 'The web shop' },
    branches: ['feature/cart'],
    writers: ['ada'],
  });
  await host.addRepository({ fullName: 'acme/secret', private: true, writers: ['ada'] });
  api = await startTestApi({
    env: {
      YOKE_GITHUB_URL: host.url,
      YOKE_GITHUB_APP_SLUG: APP.slug,
      YOKE_GITHUB_APP_CLIENT_ID: APP.clientId,
      YOKE_GITHUB_APP_CLIENT_SECRET: APP.clientSecret,
    },
  });
  member = await api.browser('member@example.test');
  admin = await api.browser('admin@example.test');
});
beforeEach(connect);
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(async () => {
  await api.close();
  await host.close();
});

async function connect(): Promise<void> {
  const { body } = await member.post<GitConnectStart>(`${ORG}/git/accounts/oauth/start`, {});
  const sent = await fetch(`${body.authorizationUrl}&login=ada`, { redirect: 'manual' });
  const back = new URL(sent.headers.get('location') ?? '');
  const answer = await member.fetch('GET', `${back.pathname}${back.search}`);
  expect(answer.headers.get('location')).toBe('/o/acme/settings/git?connect=success');
}
const disconnect = async () => {
  const { body } = await member.get<{ items: GitAccountView[] }>(`${ORG}/git/accounts`);
  for (const { id } of body.items) await member.call('DELETE', `${ORG}/git/accounts/${id}`);
};

async function boot(sessionId: string) {
  const { token } = await bootMachine(api, sessionId);
  const client = await startRuntime(api, token);
  cleanups.push(client.stop);
  await until(async () => (await currentMachine(api, sessionId)).status === 'running', 'machine to run');
  return client;
}
async function running(repository: object = { fullName: 'acme/web' }, ...others: object[]) {
  const session = await api.createSession(member, { repositories: [repository, ...others] });
  return { sessionId: session.id, ...(await boot(session.id)) };
}
const repositoryOf = async (sessionId: string) =>
  (await member.get<Session>(`${ORG}/sessions/${sessionId}`)).body.repository;

async function run(sessionId: string, body: string) {
  const { turnId } = await api.post(member, sessionId, body);
  await notifyMachine(api, await currentMachine(api, sessionId));
  const { status, error } = await until(
    async () => {
      const turn = await api.db.owner
        .selectFrom('turns')
        .select(['status', 'error'])
        .where('id', '=', turnId)
        .executeTakeFirstOrThrow();
      return ['completed', 'failed'].includes(turn.status) && turn;
    },
    'the turn to end',
    40_000,
  );
  const events = await api.db.owner
    .selectFrom('events')
    .select(['type', 'payload'])
    .where('turn_id', '=', turnId)
    .orderBy('seq')
    .execute();
  const said = events
    .flatMap(({ type, payload }) => (type === 'message.delta' ? [(payload as { text: string }).text] : []))
    .join('');
  const repository = events.flatMap(({ type, payload }) =>
    type === 'repository.status' ? [payload as { change: string; [key: string]: unknown }] : [],
  );
  return { status, error, said, repository, events };
}
const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)('git', args, { cwd, encoding: 'utf8' })).stdout.trim();

async function everything(directory: string): Promise<string> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  return (await Promise.all(files.map((e) => readFile(join(e.parentPath, e.name), 'latin1')))).join('\n');
}

describe('a session on a private repository', () => {
  it('works in it, pushes, and leaves no token anywhere', async () => {
    const { sessionId, workdir, logs } = await running();
    const turn = await run(sessionId, '/read README.md');
    expect(turn).toMatchObject({ status: 'completed', said: 'The web shop' });
    expect(turn.repository.map(({ change }) => change)).toEqual(['cloning', 'cloned']);
    const branch = `yoke/${sessionId.slice(-8)}-new-chat`;
    const position = { branch, baseBranch: 'main', workBranch: branch };
    expect(turn.repository[1]).toMatchObject({ replaced: false, repository: position });
    expect(await repositoryOf(sessionId)).toMatchObject({ status: 'ready', problem: null, ...position });

    const directory = join(workdir, 'web');
    await git(directory, 'checkout', '-q', '-b', 'agent/work');
    await writeFile(join(directory, 'WORK.md'), 'done');
    await git(directory, 'add', '.');
    await git(directory, 'commit', '-q', '-m', 'Work');
    await git(directory, 'push', '-q', '-u', 'origin', 'agent/work');
    expect(host.git('acme/web', 'show', 'agent/work:WORK.md')).toBe('done');
    expect(host.git('acme/web', 'log', '-1', '--format=%ae', 'agent/work')).toMatch(
      /^\d+\+ada@users\.noreply\.127\.0\.0\.1$/,
    );
    const next = await run(sessionId, 'hello');
    expect(next.repository).toMatchObject([{ change: 'moved', repository: { branch: 'agent/work' } }]);
    expect(await repositoryOf(sessionId)).toMatchObject({ branch: 'agent/work' });

    // The host saw the machine use tokens. They are for this repository only.
    expect(host.gitRequests.some((line) => line.startsWith('ada '))).toBe(true);
    const audit = JSON.stringify(await api.audit());
    expect(audit).toContain('git_credential.issue');
    const environments = (
      await Promise.all(
        (await readdir('/proc'))
          .filter((name) => /^\d+$/.test(name))
          .map((pid) => readFile(`/proc/${pid}/environ`, 'latin1').catch(() => '')),
      )
    ).join('\n');
    for (const [where, text] of Object.entries({
      disk: await everything(workdir),
      events: JSON.stringify([turn.events, next.events]),
      runtime: logs.join(''),
      api: api.logs.join(''),
      audit,
      environments,
    })) {
      for (const value of host.issued) expect(text.includes(value), where).toBe(false);
    }
  });

  it('gets no credential for another repository or host', async () => {
    const { sessionId, workdir } = await running();
    await run(sessionId, 'hello');
    const directory = join(workdir, 'web');
    // The App and the person reach it, and the session was not made for it.
    await expect(git(directory, 'ls-remote', `${host.url}/acme/secret.git`)).rejects.toThrow(
      /this session may only sign in for acme\/web/,
    );
    const elsewhere = 'protocol=https\nhost=elsewhere.test\npath=acme/web.git\n';
    const asked = promisify(execFile)('sh', ['-c', `printf '${elsewhere}\\n' | git credential fill`], {
      cwd: directory,
      env: { PATH: process.env['PATH'], GIT_TERMINAL_PROMPT: '0' },
    });
    await expect(asked).rejects.toThrow(/may only sign in/);
  });

  it('reaches every repository of the account where the setting says so, and only those of allowed owners', async () => {
    const { sessionId, workdir } = await running();
    const set = (key: string, value: unknown) =>
      admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes: [{ key, value }] });
    await run(sessionId, 'hello');
    const other = (name = 'acme/secret') => git(join(workdir, 'web'), 'ls-remote', `${host.url}/${name}.git`);
    await expect(other()).rejects.toThrow(/may only sign in for acme\/web/);
    // From the next request on, without another turn.
    await set('git.repositoryAccess', 'account');
    expect(await other()).toContain('refs/heads/main');
    const issued = (await api.audit()).filter(({ action }) => action === 'git_credential.issue');
    expect(JSON.stringify(issued.at(-1))).toMatch(
      /acme\/secret.*"chosen":false|"chosen":false.*acme\/secret/,
    );
    // In a turn, git signs in outside of the clone too, where nothing configures it.
    const clone = `cd .. && git clone -q ${host.url}/acme/secret.git && ls -d secret`;
    expect((await run(sessionId, `/shell ${clone}`)).said).toContain('secret');
    await set('git.allowedOwners', ['github/globex']);
    await expect(other()).rejects.toThrow(/git\.allowedOwners/);
    await set('git.allowedOwners', []);
    await set('git.repositoryAccess', 'selected');
    await expect(other()).rejects.toThrow(/may only sign in for acme\/web/);
  });

  it('has several, side by side, and gets credentials for each of them', async () => {
    const { sessionId, workdir } = await running({ fullName: 'acme/web' }, { fullName: 'acme/secret' });
    const turn = await run(sessionId, '/read README.md');
    expect(turn.said).toBe('The web shop');
    const { body } = await member.get<Session>(`${ORG}/sessions/${sessionId}`);
    expect(body.repositories).toMatchObject([
      { fullName: 'acme/web', directory: 'web', status: 'ready' },
      { fullName: 'acme/secret', directory: 'secret', status: 'ready' },
    ]);
    expect(body.repository).toEqual(body.repositories?.[0]);
    for (const name of ['web', 'secret']) await git(join(workdir, name), 'fetch', 'origin');
    await expect(git(join(workdir, 'web'), 'ls-remote', `${host.url}/acme/none.git`)).rejects.toThrow(
      /may only sign in for acme\/web, acme\/secret/,
    );
  });

  it('goes on without one that is not the first, and tries it again', async () => {
    host.setAccess('acme/secret', 'ada', 'none');
    const { sessionId } = await running({ fullName: 'acme/web' }, { fullName: 'acme/secret' });
    expect(await run(sessionId, '/read README.md')).toMatchObject({
      status: 'completed',
      said: 'The web shop',
    });
    const states = async () =>
      (await member.get<Session>(`${ORG}/sessions/${sessionId}`)).body.repositories?.map((one) => one.status);
    expect(await states()).toEqual(['ready', 'failed']);
    host.setAccess('acme/secret', 'ada', 'write');
    await run(sessionId, 'hello');
    expect(await states()).toEqual(['ready', 'ready']);
  });

  it('survives a renewed token, and stops at the next request once the account is disconnected', async () => {
    const { sessionId, workdir } = await running();
    await run(sessionId, 'hello');
    const directory = join(workdir, 'web');
    // Past the end of the tokens that the api and the machine had.
    api.clock.advance(9 * 3_600);
    const { refreshes } = host.counts;
    await git(directory, 'fetch', 'origin');
    expect(host.counts.refreshes).toBe(refreshes + 1);

    await disconnect();
    await expect(git(directory, 'fetch', 'origin')).rejects.toThrow(
      /the git account of this session was disconnected/,
    );
    // The session goes on without its host.
    expect((await run(sessionId, '/read README.md')).said).toBe('The web shop');
    // And with it, once the same person at the host is connected again.
    await connect();
    await git(directory, 'fetch', 'origin');
  });

  it('stops at the next request once a setting no longer allows the repository', async () => {
    const { sessionId, workdir } = await running();
    await run(sessionId, 'hello');
    const change = (value: string[]) =>
      admin.call('PUT', `${ORG}/settings`, {
        scope: 'organization',
        changes: [{ key: 'git.allowedOwners', value }],
      });
    await change(['github/globex']);
    await expect(git(join(workdir, 'web'), 'fetch', 'origin')).rejects.toThrow(/git\.allowedOwners/);
    await change([]);
  });

  it('says why it cannot be cloned, and can be tried again', async () => {
    host.setAccess('acme/web', 'ada', 'none');
    const { sessionId } = await running();
    const failed = await run(sessionId, '/read README.md');
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/^could not clone acme\/web: /);
    expect(failed.repository.at(-1)).toMatchObject({
      change: 'failed',
      repository: { status: 'failed', problem: 'no_access' },
    });
    host.setAccess('acme/web', 'ada', 'write');
    expect(await run(sessionId, '/read README.md')).toMatchObject({
      status: 'completed',
      said: 'The web shop',
    });
    expect(await repositoryOf(sessionId)).toMatchObject({ status: 'ready', problem: null });
  });

  it('does not stop the agent when the git account is gone, which is said once', async () => {
    const { sessionId } = await running();
    await disconnect();
    const first = await run(sessionId, 'hello');
    expect(first).toMatchObject({ status: 'completed', said: 'Echo: hello' });
    const news = ({ events }: typeof first) =>
      events.flatMap(({ type, payload }) => (type === 'resource.changed' ? [payload] : []));
    expect(news(first)).toMatchObject([
      {
        resource: { kind: 'git_account', name: 'acme/web' },
        problem: { code: 'sign_in_required', reason: 'it was disconnected' },
      },
    ]);
    expect(first.repository.at(-1)).toMatchObject({ repository: { problem: 'account_unavailable' } });
    expect(news(await run(sessionId, 'again'))).toEqual([]);
  });

  it('is cloned again on a new machine, at the branch where the session was', async () => {
    const { sessionId, stop } = await running({ fullName: 'acme/web', ref: 'feature/cart' });
    expect((await run(sessionId, '/read BRANCH')).said).toBe('feature/cart');
    await stop();
    await moveMachine(api, await currentMachine(api, sessionId), ['end', 'gone']);
    await boot(sessionId);
    const again = await run(sessionId, '/read BRANCH');
    expect(again.said).toBe('feature/cart');
    expect(again.repository.at(-1)).toMatchObject({
      change: 'cloned',
      replaced: true,
      // Its own branch was never pushed, so it starts again from where the session was made.
      repository: { branch: expect.stringMatching(/^yoke\//) as string, baseBranch: 'feature/cart' },
    });
  });
});

it('gives nothing to a machine whose session has no git account, or is over', async () => {
  const ask = async (sessionId: string) => {
    const { token } = await bootMachine(api, sessionId);
    const client = await RawRuntime.connect(api, token);
    cleanups.push(() => {
      client.drop();
    });
    await client.next('welcome');
    const request = async () => {
      const seen = client.received.length;
      client.send({
        type: 'git.credentials.request',
        requestId: '0193f3a0-0000-7000-8000-000000000001',
        protocol: 'http',
        host: new URL(host.url).host,
        path: 'acme/web.git',
        fresh: false,
      });
      const frame = await until(
        () => client.received.slice(seen).find(({ type }) => type === 'git.credentials.result'),
        'an answer',
      );
      return frame.type === 'git.credentials.result' ? frame.result : undefined;
    };
    return request;
  };
  const plain = await api.createSession(member);
  const byAddress = await api.createSession(member, { repository: { url: `${host.url}/acme/web` } });
  for (const { id } of [plain, byAddress]) {
    expect(await (await ask(id))()).toMatchObject({ ok: false, problem: 'not_allowed' });
  }

  const session = await api.createSession(member, { repository: { fullName: 'acme/web' } });
  const request = await ask(session.id);
  expect(await request()).toMatchObject({ ok: true, username: 'x-access-token' });
  await member.post(`${ORG}/sessions/${session.id}/end`);
  expect(await request()).toMatchObject({ ok: false, error: 'the session is over' });
});
