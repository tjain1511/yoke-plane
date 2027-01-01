import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type {
  GitCredentialsResult,
  PullRequest,
  PullRequestAsk,
  TurnEvent,
  TurnRepository,
  TurnStart,
} from '@yoke/contracts';
import { getHarnessAdapter } from '@yoke/harness-adapters';
import { FakeControlPlane, type FakeControlPlaneOptions } from '@yoke/testing/control-plane';
import { type GitHostFixture, startGitHostFixture } from '@yoke/testing/git-host';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createLogger } from './logger.ts';
import { Redactor } from './redactor.ts';
import { Runtime, type RuntimeOptions } from './runtime.ts';

// Git starts many processes, which takes a while on a busy machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const TOKEN = 'synthetic-runtime-token-0001';
const turnId = (number: number) => `0193f3a0-0000-7000-8000-00000000000${String(number)}`;
const author = { name: 'Ada', email: '1+ada@users.noreply.github.com' };
type Answer = GitCredentialsResult['result'];

let host: GitHostFixture;
const cleanups: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  host = await startGitHostFixture();
  host.addPerson('ada', 'Ada');
  await host.addRepository({
    fullName: 'acme/web',
    private: true,
    files: { 'README.md': 'The web shop', 'src/deep/file.txt': 'deep' },
    branches: ['feature/cart'],
    writers: ['ada'],
  });
  await host.addRepository({ fullName: 'acme/open', files: { 'README.md': 'For everybody' } });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(() => host.close());

const web = (change: Partial<TurnRepository> = {}): TurnRepository => ({
  host: 'github',
  fullName: 'acme/web',
  cloneUrl: `${host.url}/acme/web.git`,
  ref: null,
  fallbackRef: null,
  authenticated: true,
  author,
  ...change,
});

/** A runtime whose control plane gives out what `answer` returns. */
async function start(
  answer: () => Answer,
  workdir?: string,
  onPullRequest?: FakeControlPlaneOptions['onPullRequest'],
  getAdapter: RuntimeOptions['getAdapter'] = getHarnessAdapter,
) {
  const asked: { path: string; fresh: boolean; host: string; protocol: string }[] = [];
  const plane = await FakeControlPlane.start({
    ...(onPullRequest && { onPullRequest }),
    onGitCredentials: ({ requestId, type: _type, ...ask }, p) => {
      asked.push(ask);
      p.send({ type: 'git.credentials.result', requestId, result: answer() });
    },
  });
  cleanups.push(() => plane.close());
  const directory = workdir ?? (await mkdtemp(join(tmpdir(), 'yoke-repository-')));
  const redactor = new Redactor();
  const logs: string[] = [];
  const runtime = new Runtime({
    controlPlaneUrl: plane.url,
    token: TOKEN,
    runtimeVersion: 'test',
    workdir: directory,
    harnesses: ['fake'],
    access: [],
    getAdapter,
    redactor,
    log: createLogger('trace', redactor, (line) => logs.push(line)),
    heartbeatIntervalMs: 30,
    backoff: { minMs: 10, maxMs: 50 },
    interruptGraceMs: 200,
    stopGraceMs: 200,
  });
  runtime.start();
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  cleanups.push(() => runtime.stop('test over'));
  await plane.waitForConnection();
  let turns = 0;
  const run = async (input: string, repository: TurnRepository): Promise<TurnEvent[]> => {
    const id = turnId(++turns);
    plane.startTurn(id, input, {
      repository,
      toolRules: [{ server: 'fake', tool: 'shell', effect: 'allow' }],
    });
    return withoutProgress((await plane.turnEnd(id)).map(({ event }) => event));
  };
  return { plane, runtime, workdir: directory, logs, asked, run };
}

const good = (token: string): Answer => ({
  ok: true,
  username: 'x-access-token',
  password: token,
  expiresAt: null,
});
const reply = (events: TurnEvent[]) =>
  events.flatMap((event) => (event.type === 'message.completed' ? [event.text] : []));
/** On a busy machine even a small clone can take long enough to be reported. */
const withoutProgress = (events: TurnEvent[]) =>
  events.filter(({ type }) => type !== 'repository.clone_progress');
const kinds = (events: TurnEvent[]) =>
  events.map(({ type }) => type).filter((type) => type.startsWith('repository.'));
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** Without blocking this process, which answers what git asks. */
const online = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)('git', args, { cwd, encoding: 'utf8' })).stdout.trim();

/** Every file under a directory, `.git` included. */
async function everything(directory: string): Promise<string> {
  const names = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = names.filter((entry) => entry.isFile());
  return (await Promise.all(files.map((e) => readFile(join(e.parentPath, e.name), 'latin1')))).join('\n');
}

it('clones a private repository before the first turn, and works in it', async () => {
  const token = host.addPersonalToken({ login: 'ada', repositories: ['acme/web'], write: true });
  const { run, workdir, asked, logs } = await start(() => good(token));
  const events = await run('/read README.md', web());
  expect(reply(events)).toEqual(['The web shop']);
  const commit = host.git('acme/web', 'rev-parse', 'main').trim();
  expect(events.slice(0, 2)).toEqual([
    { type: 'repository.cloning' },
    {
      type: 'repository.cloned',
      branch: 'main',
      commit,
      seconds: expect.any(Number) as number,
      missingRef: null,
      baseBranch: 'main',
      directory: 'web',
    },
  ]);
  expect(asked[0]).toMatchObject({
    protocol: 'http',
    host: new URL(host.url).host,
    path: 'acme/web.git',
    fresh: false,
  });

  const directory = join(workdir, 'web');
  expect(git(directory, 'remote', 'get-url', 'origin')).toBe(`${host.url}/acme/web.git`);
  expect(git(directory, 'config', 'user.email')).toBe(author.email);
  // The files of the platform and the harness are not in the repository.
  expect(git(directory, 'status', '--porcelain')).toBe('');
  expect(await readFile(join(directory, 'src/deep/file.txt'), 'utf8')).toBe('deep');

  // The second turn finds it, and a push goes through the helper too.
  expect(kinds(await run('/read README.md', web()))).toEqual([]);
  await writeFile(join(directory, 'NEW.md'), 'new');
  git(directory, 'add', '.');
  git(directory, 'commit', '--quiet', '-m', 'Add a file');
  await online(directory, 'push', '--quiet', 'origin', 'main');
  expect(host.git('acme/web', 'log', '-1', '--format=%an <%ae>', 'main').trim()).toBe(
    `${author.name} <${author.email}>`,
  );
  const last = await run('hello', web());
  expect(last.at(-2)).toEqual({
    type: 'repository.moved',
    branch: 'main',
    commit: git(directory, 'rev-parse', 'HEAD'),
  });
  expect(last.at(-1)).toMatchObject({ type: 'turn.completed' });

  // The token was needed all along, and is nowhere.
  expect(await everything(workdir)).not.toContain(token);
  expect(logs.join('\n')).not.toContain(token);
  expect(JSON.stringify(process.env)).not.toContain(token);
  expect(git(directory, 'config', '--list', '--show-origin')).not.toContain(token);
});

it('masks a token that an agent makes git print', async () => {
  const token = host.addPersonalToken({ login: 'ada', write: true });
  const { run } = await start(() => good(token));
  await run('hello', web());
  expect(reply(await run(`the token is ${token}`, web()))).toEqual(['Echo: the token is [redacted]']);
});

it('gets a new token when the host refuses the last one, and stops when the account is gone', async () => {
  const first = host.addPersonalToken({ login: 'ada', repositories: ['acme/web'] });
  let answer = good(first);
  const { run, workdir, asked } = await start(() => answer);
  await run('hello', web());
  const directory = join(workdir, 'web');

  host.expireTokens();
  await expect(online(directory, 'fetch', 'origin')).rejects.toThrow();
  answer = good(host.addPersonalToken({ login: 'ada', repositories: ['acme/web'] }));
  await online(directory, 'fetch', 'origin');
  expect(asked.at(-1)?.fresh).toBe(true);

  answer = { ok: false, problem: 'account_unavailable', error: 'the git account was disconnected' };
  await expect(online(directory, 'fetch', 'origin')).rejects.toThrow(/the git account was disconnected/);
});

it('tries once more when a token is refused during the clone', async () => {
  const stale = host.addPersonalToken({ login: 'ada' });
  host.expireTokens();
  const answers = [good(stale), good(host.addPersonalToken({ login: 'ada' }))];
  const { run, logs } = await start(
    () => (answers.length > 1 ? answers.shift() : answers[0]) ?? good('none'),
  );
  // The first answer is refused by the host; git forgets it and the clone starts again.
  const events = await run('hello', web());
  expect(kinds(events), logs.join('')).toEqual(['repository.cloning', 'repository.cloned']);
});

it('says why a clone failed, and tries again with the next turn', async () => {
  let answer: Answer = { ok: false, problem: 'not_allowed', error: 'the setting does not allow it' };
  const { run, workdir } = await start(() => answer);
  const failed = await run('hello', web());
  expect(failed).toEqual([
    { type: 'repository.cloning' },
    { type: 'repository.clone_failed', problem: 'not_allowed' },
    { type: 'turn.failed', error: 'could not clone acme/web: the setting does not allow it' },
  ]);
  expect((await readdir(workdir)).filter((name) => name !== '.yoke')).toEqual([]);

  // Another person's token.
  answer = good(host.addPersonalToken({ login: 'ada', repositories: ['acme/open'] }));
  expect((await run('hello', web())).at(-2)).toEqual({
    type: 'repository.clone_failed',
    problem: 'no_access',
  });
  answer = good(host.addPersonalToken({ login: 'ada' }));
  expect((await run('hello', web({ ref: 'nope', fallbackRef: 'nope' }))).at(-2)).toEqual({
    type: 'repository.clone_failed',
    problem: 'ref_not_found',
  });
  expect(reply(await run('/read README.md', web()))).toEqual(['The web shop']);
});

it('checks out a branch, a tag or a commit, and what was asked for when that is gone', async () => {
  const token = host.addPersonalToken({ login: 'ada' });
  const commit = host.git('acme/web', 'rev-parse', 'feature/cart').trim();
  host.git('acme/web', 'tag', '--force', 'v1', commit);
  const cloned = async (ref: string | null, fallbackRef: string | null) => {
    const { run } = await start(() => good(token));
    const events = await run('/read BRANCH', web({ ref, fallbackRef }));
    const event = events.find(({ type }) => type === 'repository.cloned');
    return { event, text: reply(events)[0] };
  };
  const onBranch = { branch: 'feature/cart', commit, missingRef: null };
  expect(await cloned('feature/cart', 'feature/cart')).toMatchObject({
    event: onBranch,
    text: 'feature/cart',
  });
  for (const ref of ['v1', commit]) {
    expect(await cloned(ref, ref)).toMatchObject({ event: { branch: null, commit }, text: 'feature/cart' });
  }
  expect(await cloned('agent/unpushed', 'feature/cart')).toMatchObject({
    event: { ...onBranch, missingRef: 'agent/unpushed' },
  });
  expect(await cloned('agent/unpushed', null)).toMatchObject({
    event: { branch: 'main', missingRef: 'agent/unpushed' },
  });
});

it('clones a public repository without asking for anything', async () => {
  const { run, asked } = await start(() => good('unused-token'));
  const open = web({
    fullName: 'acme/open',
    cloneUrl: `${host.url}/acme/open.git`,
    authenticated: false,
    author: null,
  });
  expect(reply(await run('/read README.md', open))).toEqual(['For everybody']);
  // A private one looks like one that does not exist.
  const { run: other } = await start(() => good('unused-token'));
  expect((await other('hello', web({ authenticated: false }))).at(-2)).toEqual({
    type: 'repository.clone_failed',
    problem: 'no_access',
  });
  expect(asked).toEqual([]);
});

it('says when the host cannot be reached', async () => {
  const { run } = await start(() => good('unused-token'));
  const events = await run('hello', web({ cloneUrl: 'http://127.0.0.1:9/acme/web.git' }));
  expect(events.at(-2)).toEqual({ type: 'repository.clone_failed', problem: 'unreachable' });
});

it('ends a clone that somebody stops', async () => {
  // Never answers, so git waits.
  const plane = await FakeControlPlane.start();
  cleanups.push(() => plane.close());
  const workdir = await mkdtemp(join(tmpdir(), 'yoke-repository-'));
  const redactor = new Redactor();
  const runtime = new Runtime({
    controlPlaneUrl: plane.url,
    token: TOKEN,
    runtimeVersion: 'test',
    workdir,
    harnesses: ['fake'],
    access: [],
    getAdapter: getHarnessAdapter,
    redactor,
    log: createLogger('fatal', redactor),
    heartbeatIntervalMs: 30,
  });
  runtime.start();
  cleanups.push(() => rm(workdir, { recursive: true, force: true }));
  cleanups.push(() => runtime.stop('test over'));
  await plane.waitForConnection();
  const id = turnId(1);
  plane.startTurn(id, 'hello', { repository: web() });
  const waits = () => plane.received.some(({ frame }) => frame.type === 'git.credentials.request');
  await plane.waitFor(waits, 'git to ask');
  plane.send({ type: 'turn.interrupt', turnId: id });
  expect((await plane.turnEnd(id)).at(-1)?.event).toEqual({ type: 'turn.failed', error: 'interrupted' });
});

it('finds the repository again after the runtime was started again', async () => {
  const token = host.addPersonalToken({ login: 'ada' });
  const first = await start(() => good(token));
  await first.run('hello', web());
  const directory = join(first.workdir, 'web');
  await writeFile(join(directory, 'mine.txt'), 'not committed');
  await first.runtime.stop('restart');
  await expect(online(directory, 'fetch', 'origin')).rejects.toThrow(/cannot be reached/);

  const second = await start(() => good(token), first.workdir);
  // Before any turn, for people at a terminal.
  await vi.waitFor(() => online(directory, 'fetch', 'origin'), { timeout: 5_000 });
  const events = await second.run('/read mine.txt', web());
  expect(kinds(events)).toEqual(['repository.changes']);
  expect(reply(events)).toEqual(['not committed']);
});

it('leaves alone what has the name of the repository already', async () => {
  const token = host.addPersonalToken({ login: 'ada' });
  const workdir = await mkdtemp(join(tmpdir(), 'yoke-repository-'));
  await mkdir(join(workdir, 'web'));
  const { run } = await start(() => good(token), workdir);
  expect(reply(await run('/read README.md', web()))).toEqual(['The web shop']);
  expect(existsSync(join(workdir, 'web-2', '.git'))).toBe(true);
  expect(await readdir(join(workdir, 'web'))).toEqual([]);
});

const WORK = 'yoke/1234abcd-cart';
const own = (change: Partial<TurnRepository> = {}) => web({ workBranch: WORK, ...change });
const cloned = (events: TurnEvent[]) => events.find(({ type }) => type === 'repository.cloned');
const reported = (events: TurnEvent[]) =>
  events.flatMap((event) => (event.type === 'repository.changes' ? [event.changes] : []));

it('works on a branch of the session, and reports what a turn did there', async () => {
  const token = host.addPersonalToken({ login: 'ada', write: true });
  const { run, workdir, plane } = await start(() => good(token));
  const first = await run('hello', own());
  expect(cloned(first)).toMatchObject({ branch: WORK, baseBranch: 'main', missingRef: null });
  // Nothing was changed, so there is nothing to say.
  expect(reported(first)).toEqual([]);

  const directory = join(workdir, 'web');
  await writeFile(join(directory, 'README.md'), 'The web shop\nwith a cart\n');
  await writeFile(join(directory, 'cart.ts'), 'one\ntwo');
  await writeFile(join(directory, 'logo.bin'), Buffer.from([0, 1, 2]));
  await writeFile(join(directory, 'a name\twith\nspecial ü.txt'), 'x\n');
  git(directory, 'rm', '--quiet', 'src/deep/file.txt');
  const [changes] = reported(await run('hello', own()));
  expect(changes).toMatchObject({
    branch: WORK,
    base: 'main',
    published: false,
    counts: { files: 5, additions: 5, deletions: 2, uncommitted: 5, ahead: 0, behind: 0, unpushed: 0 },
    commits: [],
  });
  const line = (path: string, change: string, additions: number, deletions: number, binary = false) => ({
    path,
    change,
    additions,
    deletions,
    binary,
    state: 'uncommitted',
  });
  expect(changes?.files).toEqual([
    line('README.md', 'modified', 2, 1),
    line('a name\twith\nspecial ü.txt', 'added', 1, 0),
    line('cart.ts', 'added', 2, 0),
    line('logo.bin', 'added', 0, 0, true),
    line('src/deep/file.txt', 'deleted', 0, 1),
  ]);
  // The same again is not news.
  expect(reported(await run('hello', own()))).toEqual([]);

  const diff = async (path: string) => plane.askRepository({ kind: 'diff', path });
  expect(await diff('README.md')).toMatchObject({
    ok: true,
    diff: { binary: false, truncated: false, text: expect.stringContaining('+with a cart') as string },
  });
  expect(await diff('cart.ts')).toMatchObject({
    diff: { text: expect.stringContaining('+one\n+two') as string },
  });
  expect(await diff('logo.bin')).toMatchObject({ diff: { binary: true, text: '' } });
  // Not a pattern, and nothing outside of the repository.
  for (const path of ['*.md', '../.yoke/git/repositories.json', '/etc/hostname']) {
    expect(await diff(path), path).toMatchObject({ ok: false });
  }
});

it('commits and pushes what a person asks for, as the person', async () => {
  const token = host.addPersonalToken({ login: 'ada', write: true });
  const { run, workdir, plane } = await start(() => good(token));
  await run('hello', own({ workBranch: 'yoke/push-1' }));
  const directory = join(workdir, 'web');
  const commit = (message: string, by: typeof author | null = author) =>
    plane.askRepository({ kind: 'commit', message }, by);
  const push = () => plane.askRepository({ kind: 'push' });
  expect(await commit('Nothing')).toMatchObject({ ok: false, problem: 'nothing_to_commit' });
  expect(await push()).toMatchObject({ ok: false, problem: 'nothing_to_push' });

  await writeFile(join(directory, 'cart.ts'), 'one\n');
  expect(await commit('Add a cart', null)).toMatchObject({ ok: false, problem: 'no_author' });
  const by = { name: 'Ada at work', email: 'ada@example.test' };
  const done = await commit('--amend is only text\n\n# not a comment', by);
  expect(done).toMatchObject({
    ok: true,
    commit: { subject: '--amend is only text' },
    changes: {
      counts: { files: 1, uncommitted: 0, ahead: 1, unpushed: 1 },
      files: [{ path: 'cart.ts', state: 'committed' }],
      commits: [{ subject: '--amend is only text' }],
    },
  });
  expect(git(directory, 'log', '-1', '--format=%an <%ae> %cn <%ce>%n%b')).toBe(
    'Ada at work <ada@example.test> Ada at work <ada@example.test>\n# not a comment',
  );

  expect(await push()).toMatchObject({
    ok: true,
    pushed: 1,
    changes: { published: true, counts: { unpushed: 0, ahead: 1 }, files: [{ state: 'pushed' }] },
  });
  expect(host.git('acme/web', 'rev-parse', 'yoke/push-1').trim()).toBe(git(directory, 'rev-parse', 'HEAD'));
  // The control plane has this already.
  expect(kinds(await run('hello', own()))).toEqual([]);

  // Somebody else pushed to the branch, and the base moved on.
  const other = host.git('acme/web', 'rev-parse', 'feature/cart').trim();
  host.git('acme/web', 'update-ref', 'refs/heads/yoke/push-1', other);
  await writeFile(join(directory, 'cart.ts'), 'two\n');
  await commit('Change the cart');
  expect(await push()).toMatchObject({ ok: false, problem: 'push_rejected' });
  expect(host.git('acme/web', 'rev-parse', 'yoke/push-1').trim()).toBe(other);
});

it('changes nothing on the base branch, with conflicts, or while a turn runs', async () => {
  const token = host.addPersonalToken({ login: 'ada', write: true });
  const { run, workdir, plane } = await start(() => good(token));
  const commit = () => plane.askRepository({ kind: 'commit', message: 'x' }, author);
  expect(await commit()).toMatchObject({ ok: false, problem: 'not_cloned' });
  await run('hello', own({ workBranch: 'yoke/refused-1' }));
  const directory = join(workdir, 'web');

  const id = turnId(9);
  plane.startTurn(id, '/slow 1', { repository: own() });
  expect(await commit()).toMatchObject({ ok: false, problem: 'busy' });
  // Looking is fine.
  expect(await plane.askRepository({ kind: 'refresh' })).toMatchObject({ ok: true });
  await plane.turnEnd(id);

  await writeFile(join(directory, 'README.md'), 'mine');
  git(directory, 'checkout', '--quiet', 'main');
  expect(await commit()).toMatchObject({ ok: false, problem: 'no_work_branch' });
  expect(await plane.askRepository({ kind: 'push' })).toMatchObject({ ok: false, problem: 'no_work_branch' });
  git(directory, 'checkout', '--quiet', '--detach');
  expect(await commit()).toMatchObject({ ok: false, problem: 'no_work_branch' });

  git(directory, 'checkout', '--quiet', 'yoke/refused-1');
  await writeFile(join(directory, '.git/hooks/pre-commit'), '#!/bin/sh\necho "lint says no" >&2\nexit 1\n', {
    mode: 0o755,
  });
  expect(await commit()).toMatchObject({ ok: false, problem: 'hook_refused', error: 'lint says no' });
  await rm(join(directory, '.git/hooks/pre-commit'));
  git(directory, 'commit', '--quiet', '-m', 'mine');
  git(directory, 'checkout', '--quiet', '-b', 'theirs', 'main');
  await writeFile(join(directory, 'README.md'), 'theirs');
  git(directory, 'commit', '--quiet', '-am', 'theirs');
  expect(() => git(directory, 'merge', 'yoke/refused-1')).toThrow();
  expect(await commit()).toMatchObject({ ok: false, error: expect.stringContaining('conflicts') as string });
});

it('goes on with the branch of the session on another machine, and makes it anew when it was not pushed', async () => {
  const token = host.addPersonalToken({ login: 'ada', write: true });
  const name = 'yoke/again-1';
  const next = { workBranch: name, ref: name, fallbackRef: null, baseBranch: 'main' };
  const lost = await start(() => good(token));
  const again = await lost.run('hello', own(next));
  expect(cloned(again)).toMatchObject({ branch: name, baseBranch: 'main', missingRef: name });
  await writeFile(join(lost.workdir, 'web', 'new.txt'), 'x\n');
  await lost.plane.askRepository({ kind: 'commit', message: 'Add new.txt' }, author);
  await lost.plane.askRepository({ kind: 'push' });

  const { run, plane } = await start(() => good(token));
  const events = await run('/read new.txt', own(next));
  expect(cloned(events)).toMatchObject({ branch: name, baseBranch: 'main', missingRef: null });
  expect(reply(events)).toEqual(['x']);
  expect(reported(events)).toMatchObject([{ published: true, counts: { ahead: 1, unpushed: 0 } }]);
  expect(await plane.askRepository({ kind: 'refresh' })).toMatchObject({ changes: { base: 'main' } });

  // A tag is no branch to merge into, and a name that is taken gets a number.
  host.git('acme/web', 'tag', '--force', 'v2', 'main');
  const tagged = await start(() => good(token));
  const fromTag = await tagged.run('hello', own({ workBranch: name, ref: 'v2', fallbackRef: 'v2' }));
  expect(cloned(fromTag)).toMatchObject({ branch: `${name}-2`, baseBranch: 'main' });
});

it('masks secrets of the last turn in what it says about files', async () => {
  const token = host.addPersonalToken({ login: 'ada', write: true });
  const { run, plane, workdir } = await start(() => good(token));
  await run('hello', own());
  const id = turnId(8);
  plane.startTurn(id, 'hello', { repository: own(), secretEnv: { API_KEY: 'synthetic-secret-value' } });
  await plane.turnEnd(id);
  await writeFile(join(workdir, 'web', '.env'), 'API_KEY=synthetic-secret-value\n');
  const outcome = await plane.askRepository({ kind: 'diff', path: '.env' });
  expect(outcome).toMatchObject({ diff: { text: expect.stringContaining('+API_KEY=[redacted]') as string } });
});

it('lets the agent commit, push and open a pull request with commands that it knows', async () => {
  const token = host.addPersonalToken({ login: 'ada', write: true });
  const asked: PullRequestAsk[] = [];
  let opened: PullRequest | null = null;
  const { run, workdir } = await start(
    () => good(token),
    undefined,
    ({ requestId, ask }, plane) => {
      asked.push(ask);
      const created = ask.kind === 'create' && opened === null;
      if (created) {
        opened = {
          ...{ number: 7, url: `${host.url}/acme/web/pull/7`, title: ask.title ?? 'offered', state: 'open' },
          ...{ draft: true, checks: null, head: ask.changes.branch ?? '', base: ask.base ?? 'main' },
          refreshedAt: '2026-01-01T00:00:00.000Z',
        };
      }
      plane.send({
        type: 'pull_request.result',
        requestId,
        result: { ok: true, pullRequest: opened, created },
      });
    },
  );
  const repository = own({ workBranch: 'yoke/agent-1', agentPullRequests: true });
  const shell = async (command: string) => reply(await run(`/shell ${command}`, repository))[0];
  // On this machine nobody installed it.
  expect(await shell('pwd; command -v gh')).toBe(
    `${await realpath(join(workdir, 'web'))}\n${join(workdir, '.yoke/git/bin/gh')}`,
  );
  expect(await shell('gh pr view')).toMatch(/this session has no pull request yet.*\nexit code 1/);
  const work = 'echo x > agent.txt && git add . && git commit -qm "Add a file" && git push -q -u origin HEAD';
  expect(await shell(`${work} && gh pr create --title "Add a file" --body "It's new"`)).toBe(
    `${host.url}/acme/web/pull/7\nOpened the draft pull request #7: Add a file`,
  );
  expect(host.git('acme/web', 'log', '-1', '--format=%s %ae', 'yoke/agent-1').trim()).toBe(
    `Add a file ${author.email}`,
  );
  expect(asked.at(-1)).toMatchObject({
    ...{ kind: 'create', title: 'Add a file', body: "It's new", base: null },
    changes: { branch: 'yoke/agent-1', published: true, counts: { ahead: 1, unpushed: 0 } },
  });
  expect(await shell('printf "from a pipe" | gh pr create -t Again -F -')).toContain('is open already');
  expect(asked.at(-1)).toMatchObject({ body: 'from a pipe' });
  expect(await shell('gh pr view --json number,url -q .url')).toBe(`${host.url}/acme/web/pull/7`);
  // What the control plane would not take is refused here, and the connection stays.
  expect(await shell(`gh pr create -b x -t "${'x'.repeat(300)}"`)).toMatch(/^gh: title: .*exit code 1$/s);
  // For everything else there would have to be the real one.
  expect(await shell('gh issue list')).toMatch(/only knows .gh pr create.*exit code 1$/s);
  const real = join(workdir, 'real');
  await mkdir(real);
  await writeFile(join(real, 'gh'), '#!/bin/sh\necho "the real one: $*"\n', { mode: 0o755 });
  expect(await shell(`PATH="$PATH:${real}" gh issue list`)).toBe('the real one: issue list');

  // Without an account there is nothing to offer.
  const plain = await start(() => good(token));
  const events = await plain.run(
    '/shell command -v gh || echo none',
    web({
      authenticated: false,
      fullName: 'acme/open',
      cloneUrl: `${host.url}/acme/open.git`,
      agentPullRequests: true,
    }),
  );
  expect(reply(events)).toEqual(['none']);
});

it('tells the agent once where it is, and again when that changed', async () => {
  const token = host.addPersonalToken({ login: 'ada', write: true });
  const inputs: (string | undefined)[] = [];
  const fake = getHarnessAdapter('fake');
  const { plane, workdir } = await start(
    () => good(token),
    undefined,
    undefined,
    () => ({
      ...fake,
      run: (turn, control) => {
        inputs.push(turn.note);
        return fake.run(turn, control);
      },
    }),
  );
  let count = 0;
  const say = async (
    input: string,
    harnessSessionId: string | null,
    change: Partial<TurnRepository> = {},
  ) => {
    const id = turnId(++count);
    plane.startTurn(id, input, {
      harnessSessionId,
      repository: own({ agentPullRequests: true, ...change }),
      workspace: { maxArtifactBytes: 1_000 },
    });
    await plane.turnEnd(id);
    return inputs.at(-1);
  };
  const first = await say('hello', null);
  expect(first).toContain(`acme/web is cloned at ${join(workdir, 'web')}`);
  expect(first).toContain('gh pr create');
  expect(first).toContain(`go into ${join(workdir, 'outputs')};`);
  expect(first).not.toContain(token);
  expect(await say('hello', 'fake-1')).toBeUndefined();
  // A command of the harness has to be the start of the message.
  expect(await say('/model', null)).toBeUndefined();
  expect(await say('hello', null)).toBe(first);
  expect(await say('hello', 'fake-1', { agentPullRequests: false })).not.toContain('gh pr create');
});

const WEB = '0193f3a0-0000-7000-8000-0000000000a1';
const OPEN = '0193f3a0-0000-7000-8000-0000000000a2';
const open = (change: Partial<TurnRepository> = {}) =>
  web({ id: OPEN, fullName: 'acme/open', cloneUrl: `${host.url}/acme/open.git`, ...change });

it('clones several repositories side by side, and keeps apart what is done in each', async () => {
  const token = host.addPersonalToken({ login: 'ada', write: true });
  const about: (string | undefined)[] = [];
  const { plane, workdir } = await start(
    () => good(token),
    undefined,
    ({ requestId, repositoryId }, p) => {
      about.push(repositoryId);
      p.send({
        type: 'pull_request.result',
        requestId,
        result: { ok: true, pullRequest: null, created: false },
      });
    },
  );
  const first = web({ id: WEB, workBranch: 'yoke/two-1', agentPullRequests: true });
  const second = open({ workBranch: 'yoke/two-1', agentPullRequests: true });
  let count = 0;
  const run = async (
    input: string,
    repositories = [first, second],
    harnessSessionId: string | null = 'x',
  ) => {
    const id = turnId(++count);
    const toolRules = [{ server: 'fake', tool: 'shell', effect: 'allow' } as const];
    const [repository] = repositories;
    plane.startTurn(id, input, {
      ...{ harnessSessionId, repositories, toolRules },
      ...(repository && { repository }),
    });
    return withoutProgress((await plane.turnEnd(id)).map(({ event }) => event));
  };
  const work = await realpath(workdir);
  const began = await run('/shell pwd; ls ..', undefined, null);
  expect(reply(began)[0]).toBe(`${work}/web\nopen\nweb`);
  expect(began.filter(({ type }) => type === 'repository.cloned')).toMatchObject([
    { repositoryId: WEB, directory: 'web', branch: 'yoke/two-1' },
    { repositoryId: OPEN, directory: 'open', branch: 'yoke/two-1' },
  ]);

  const changed = await run('/shell echo x > ../open/new.txt');
  expect(changed.filter(({ type }) => type.startsWith('repository.'))).toMatchObject([
    { type: 'repository.changes', repositoryId: OPEN, changes: { counts: { files: 1 } } },
  ]);
  const message = 'Add new.txt';
  expect(await plane.askRepository({ kind: 'commit', message }, author, WEB)).toMatchObject({
    problem: 'nothing_to_commit',
  });
  expect(await plane.askRepository({ kind: 'commit', message }, author, OPEN)).toMatchObject({
    commit: { subject: message },
  });
  expect(await plane.askRepository({ kind: 'commit', message }, author, turnId(1))).toMatchObject({
    problem: 'not_cloned',
  });

  // The command is about the repository that it runs in, or the one that it names.
  await run('/shell gh pr view; cd ../open && gh pr view; gh pr list -R acme/web');
  expect(about).toEqual([WEB, OPEN, WEB]);
  expect(reply(await run('/shell cd .. && gh pr view'))[0]).toContain('acme/web, acme/open');

  // The harness stays where it is, also when that is not the first repository any more.
  expect(reply(await run('/shell pwd', [second, first]))[0]).toBe(`${work}/web`);
  expect(reply(await run('/shell pwd', [second, first], null))[0]).toBe(`${work}/open`);
});

it('starts without the first repository when its git account is gone, and says so', async () => {
  let answer: Answer = {
    ok: false,
    problem: 'account_unavailable',
    error: 'the git account was disconnected',
  };
  const { run, workdir } = await start(() => answer);
  const first = await run('hello\n/note', web());
  expect(kinds(first)).toContain('repository.clone_failed');
  expect(kinds(first)).not.toContain('turn.failed');
  expect(JSON.stringify(first)).toContain('acme/web could not be cloned: the git account was disconnected.');
  answer = good(host.addPersonalToken({ login: 'ada' }));
  expect(kinds(await run('hello', web()))).toContain('repository.cloned');
  expect(existsSync(join(workdir, 'web'))).toBe(true);
});

it('goes on without a repository that is not the first, and says so', async () => {
  const token = host.addPersonalToken({ login: 'ada' });
  const notes: (string | undefined)[] = [];
  const fake = getHarnessAdapter('fake');
  const { plane } = await start(
    () => good(token),
    undefined,
    undefined,
    () => ({ ...fake, run: (turn, control) => (notes.push(turn.note), fake.run(turn, control)) }),
  );
  const repositories = [web({ id: WEB }), open({ cloneUrl: `${host.url}/acme/gone.git` })];
  plane.startTurn(turnId(1), 'hello', { repositories });
  const events = (await plane.turnEnd(turnId(1))).map(({ event }) => event);
  expect(events).toContainEqual({
    ...{ type: 'repository.clone_failed', problem: 'no_access', repositoryId: OPEN },
  });
  expect(events.at(-1)).toMatchObject({ type: 'turn.completed' });
  expect(notes[0]).toContain('acme/open could not be cloned');
  // Without the first there is nowhere to work.
  plane.startTurn(turnId(2), 'hello', { repositories: repositories.toReversed() });
  expect((await plane.turnEnd(turnId(2))).at(-1)?.event).toMatchObject({ type: 'turn.failed' });
});

it('signs git in outside of the clones only where the control plane says so', async () => {
  const token = host.addPersonalToken({ login: 'ada', write: true });
  const { plane, asked, workdir } = await start(() => good(token));
  let count = 0;
  const shell = async (command: string, more: Partial<TurnStart>) => {
    const id = turnId(++count);
    const toolRules = [{ server: 'fake', tool: 'shell', effect: 'allow' } as const];
    plane.startTurn(id, `/shell ${command}`, { toolRules, ...more });
    return reply(withoutProgress((await plane.turnEnd(id)).map(({ event }) => event)))[0];
  };
  const clone = (name: string) =>
    `GIT_TERMINAL_PROMPT=0 git clone -q ${host.url}/acme/web.git ${name} && ls ${name}`;
  expect(await shell(clone('one'), {})).toContain('exit code');
  expect(asked).toEqual([]);
  const gitHosts = [{ url: host.url, author }];
  expect(await shell(clone('two'), { gitHosts })).toContain('README.md\nsrc');
  expect(asked[0]).toMatchObject({ path: 'acme/web.git' });
  expect(await everything(workdir)).not.toContain(token);
  // Somebody has settings of their own for git.
  const secretEnv = { GIT_CONFIG_COUNT: '0' };
  expect(await shell(clone('three'), { gitHosts, secretEnv })).toContain('exit code');
});

it('goes on with what an earlier version of the runtime cloned', async () => {
  const token = host.addPersonalToken({ login: 'ada' });
  const first = await start(() => good(token));
  await first.run('hello', web());
  await first.runtime.stop('restart');
  const state = join(first.workdir, '.yoke/git');
  const { clones, told } = JSON.parse(await readFile(join(state, 'repositories.json'), 'utf8')) as {
    clones: { id?: null }[];
    told: string;
  };
  const { id: _none, ...clone } = clones[0] ?? {};
  await writeFile(join(state, 'repository.json'), JSON.stringify({ ...clone, told }));
  await rm(join(state, 'repositories.json'));
  const second = await start(() => good(token), first.workdir);
  expect(kinds(await second.run('hello', web({ id: WEB })))).toEqual([]);
  expect(await second.plane.askRepository({ kind: 'refresh' }, null, WEB)).toMatchObject({ ok: true });
});

it('takes another repository and gives one up while the session goes on', async () => {
  const token = host.addPersonalToken({ login: 'ada' });
  const notes: (string | undefined)[] = [];
  const fake = getHarnessAdapter('fake');
  const { plane, workdir } = await start(
    () => good(token),
    undefined,
    undefined,
    () => ({ ...fake, run: (turn, control) => (notes.push(turn.note), fake.run(turn, control)) }),
  );
  let count = 0;
  const run = async (
    input: string,
    repositories: TurnRepository[],
    harnessSessionId: string | null = 'x',
  ) => {
    const id = turnId(++count);
    const toolRules = [{ server: 'fake', tool: 'shell', effect: 'allow' } as const];
    plane.startTurn(id, input, { harnessSessionId, repositories, toolRules });
    return withoutProgress((await plane.turnEnd(id)).map(({ event }) => event));
  };
  const work = await realpath(workdir);
  const [first, second] = [web({ id: WEB }), open()];
  await run('hello', [first], null);

  // Between turns, and one that the next turn does not know of yet.
  expect(await plane.askRepository({ kind: 'clone' }, null, OPEN, second)).toMatchObject({
    ok: true,
    clone: { directory: 'open', branch: 'main', baseBranch: 'main', missingRef: null },
  });
  expect(await plane.askRepository({ kind: 'refresh' }, null, OPEN)).toMatchObject({ ok: true });
  expect(kinds(await run('hello', [first]))).toEqual([]);
  expect(notes[1]).toBeUndefined();
  // Nothing is cloned twice, and the agent hears of it.
  expect(kinds(await run('hello', [first, second]))).toEqual([]);
  expect(notes[2]).toContain('repositories of this session changed');
  expect(notes[2]).toContain(`acme/open at ${work}/open`);
  expect(await plane.askRepository({ kind: 'clone' }, null, OPEN, second)).toMatchObject({
    clone: { directory: 'open', seconds: 0 },
  });

  const gone = open({ id: turnId(9), cloneUrl: `${host.url}/acme/gone.git` });
  expect(await plane.askRepository({ kind: 'clone' }, null, turnId(9), gone)).toMatchObject({
    ...{ ok: false, problem: 'no_access' },
  });

  // Files stay, unless they shall go. The directory of the harness session is there in any case.
  await plane.askRepository({ kind: 'forget', deleteFiles: false }, null, OPEN);
  expect(await plane.askRepository({ kind: 'refresh' }, null, OPEN)).toMatchObject({ problem: 'not_cloned' });
  expect(existsSync(join(workdir, 'open/README.md'))).toBe(true);
  await plane.askRepository({ kind: 'forget', deleteFiles: true }, null, WEB);
  await run('hello', []);
  const last = await run('/shell pwd; ls -A', []);
  expect(reply(last)[0]).toBe(`${work}/web`);
  expect(notes[3]).toContain('It has none any more.');
  expect(reply(await run('/shell pwd', [], null))[0]).toBe(work);
});

it('lets a turn wait for a clone that a person asked for, instead of cloning twice', async () => {
  const token = host.addPersonalToken({ login: 'ada' });
  const { plane, workdir } = await start(() => good(token));
  const asked = plane.askRepository({ kind: 'clone' }, null, WEB, web({ id: WEB }));
  plane.startTurn(turnId(1), 'hello', { repositories: [web({ id: WEB })] });
  expect(kinds((await plane.turnEnd(turnId(1))).map(({ event }) => event))).toEqual([]);
  expect(await asked).toMatchObject({ ok: true });
  expect(existsSync(join(workdir, 'web-2'))).toBe(false);
});
