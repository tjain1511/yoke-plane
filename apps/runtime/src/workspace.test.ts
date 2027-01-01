import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type BackgroundTask,
  type MachineServersTask,
  FILE_CHUNK_BYTES,
  MAX_DIRECTORY_PAGE,
  type WorkspaceAnswerOf,
  WorkspaceOutcome,
  type WorkspaceQueryInput,
  WorkspaceRequest,
} from '@yoke/contracts';
import { getHarnessAdapter } from '@yoke/harness-adapters';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtifactChannel } from './artifacts.ts';
import { createLogger } from './logger.ts';
import { AgentProcesses } from './processes.ts';
import { Redactor } from './redactor.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SECRET = 'synthetic-secret-value-0001';
const TURN = '0193f3a0-0000-7000-8000-000000000001';

let around: string;
let workdir: string;
let redactor: Redactor;
let workspace: Workspace;
let taken: { path: string; title: string | null; content: Buffer }[];
let lose: number;

/** Takes files as the control plane does, and loses some of the answers when told to. */
function openArtifact(): ArtifactChannel {
  let file: { path: string; title: string | null; bytes: number; sha256: string } | undefined;
  let content = Buffer.alloc(0);
  const reply = () => {
    if (lose > 0) {
      lose--;
      file = undefined;
      return Promise.resolve(null);
    }
    if (!file) return Promise.resolve(null);
    if (content.length < file.bytes) {
      return Promise.resolve({ ok: true as const, next: content.length, artifact: null });
    }
    expect(createHash('sha256').update(content).digest('hex')).toBe(file.sha256);
    const { path, title, bytes, sha256 } = file;
    taken.push({ path, title, content });
    const at = '2026-01-02T03:04:05.000Z';
    const artifact = {
      ...{ id: TURN, title: title ?? path, path, bytes, sha256, createdAt: at, updatedAt: at },
      ...{ fileKind: 'text' as const, mediaType: 'text/plain' },
    };
    return Promise.resolve({ ok: true as const, next: null, artifact });
  };
  return {
    offer: (offer) => {
      file = offer;
      content = Buffer.alloc(0);
      return reply();
    },
    part: ({ offset, data }) => {
      if (file) expect(offset).toBe(content.length);
      content = Buffer.concat([content, Buffer.from(data, 'base64')]);
      return reply();
    },
    close: () => undefined,
  };
}

beforeEach(async () => {
  around = await mkdtemp(join(tmpdir(), 'yoke-workspace-'));
  workdir = join(around, 'workspace');
  await mkdir(workdir);
  await writeFile(join(around, 'outside.txt'), 'outside');
  redactor = new Redactor();
  redactor.remember('turn', [SECRET]);
  taken = [];
  lose = 0;
  workspace = new Workspace({
    ...{ workdir, redactor, openArtifact },
    log: createLogger('silent', redactor),
    directory: () => join(workdir, 'web'),
    baseOf: () => undefined,
    processes: new AgentProcesses(workdir),
    getAdapter: getHarnessAdapter,
    readOutput: (turnId, activityId) =>
      turnId === TURN && activityId === 'c' ? { text: `token ${SECRET}`, bytes: 90 } : undefined,
  });
});
afterEach(() => rm(around, { recursive: true, force: true }));

const put = async (path: string, content: string | Buffer = 'text\n') => {
  await mkdir(dirname(join(workdir, path)), { recursive: true });
  await writeFile(join(workdir, path), content);
};
const git = (directory: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd: join(workdir, directory),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...{ PATH: process.env['PATH'], HOME: around, GIT_CONFIG_NOSYSTEM: '1' },
      ...{ GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.test' },
      ...{ GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.test' },
    },
  }).trim();

/** Through the schemas, as it travels. */
async function ask(query: WorkspaceQueryInput, maxSeconds = 30): Promise<WorkspaceOutcome> {
  const request = { type: 'workspace.request', requestId: TURN, task: query, maxSeconds };
  return WorkspaceOutcome.parse(await workspace.answer(WorkspaceRequest.parse(request)));
}
async function get<Kind extends WorkspaceQueryInput['kind']>(
  query: Extract<WorkspaceQueryInput, { kind: Kind }>,
): Promise<WorkspaceAnswerOf<Kind>> {
  const outcome = await ask(query);
  if (!outcome.ok) throw new Error(`${outcome.problem}: ${outcome.error}`);
  return outcome.answer as WorkspaceAnswerOf<Kind>;
}
describe('background work', () => {
  const background = (task: BackgroundTask) => workspace.answer({ task, maxSeconds: 10 });

  it('gives an output without secrets, and says when there is none', async () => {
    const ask = { kind: 'activity_output', turnId: TURN, maxBytes: 100 } as const;
    expect(await background({ ...ask, activityId: 'c' })).toEqual({
      ok: true,
      answer: { kind: 'activity_output', text: 'token [redacted]', bytes: 90 },
    });
    expect(await background({ ...ask, activityId: 'd' })).toMatchObject({ ok: false, problem: 'not_found' });
  });

  it('lists nothing of others, and cannot end what is not there', async () => {
    expect(await background({ kind: 'processes' })).toEqual({
      ok: true,
      answer: { kind: 'processes', processes: [] },
    });
    expect(await background({ kind: 'end_process', processId: '1-1' })).toMatchObject({
      ...{ ok: false, problem: 'not_found' },
    });
  });
});

describe('the MCP servers of the harness', () => {
  const servers = (task: MachineServersTask) => workspace.answer({ task, maxSeconds: 10 });
  const use = { taken: ['designs'], repository: [] };

  it('lists those that were added and those that the repository names, and removes one', async () => {
    const stdio = { command: 'node', args: ['server.mjs', SECRET] };
    await put('web/.git/HEAD');
    await put('web/.mcp.json', JSON.stringify({ mcpServers: { theirs: stdio } }));
    const mine = { mine: stdio, designs: stdio };
    await put('.yoke/harness/fake/servers.json', JSON.stringify({ mcpServers: mine }));
    const answer = await servers({ kind: 'servers', harness: 'fake', use });
    expect(answer).toMatchObject({
      ok: true,
      answer: {
        servers: [
          { name: 'mine', origin: 'user', state: 'new', target: 'node' },
          { name: 'designs', origin: 'user', state: 'shadowed' },
          { name: 'theirs', origin: 'repository', state: 'offered', target: 'node server.mjs [redacted]' },
        ],
      },
    });
    expect(WorkspaceOutcome.parse(answer)).toEqual(answer);
    const remove = { kind: 'remove_server', harness: 'fake', name: 'mine', origin: 'user' } as const;
    expect(await servers(remove)).toEqual({ ok: true, answer: { kind: 'remove_server' } });
    expect(await servers(remove)).toMatchObject({ ok: false, problem: 'not_found' });
  });

  it('has none of a harness that uses none', async () => {
    expect(await servers({ kind: 'servers', harness: 'antigravity', use })).toEqual({
      ok: true,
      answer: { kind: 'servers', servers: [] },
    });
  });
});

const problem = async (query: WorkspaceQueryInput) => {
  const outcome = await ask(query);
  return outcome.ok ? 'none' : outcome.problem;
};
const names = async (path: string, ignored = false) =>
  (await get({ kind: 'list', path, ignored })).entries.map(({ name }) => name);
const text = async (path: string, commit: string | null = null) =>
  Buffer.from((await get({ kind: 'file', path, commit })).data, 'base64').toString();

/** A clone with one commit, a second one that only it has, and changes on top. */
async function repository() {
  await put('origin/README.md', 'one\ntwo\nthree\nfour\nfive\n');
  await put('origin/src/old.ts', 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n');
  await put('origin/.gitignore', 'dist/\n*.log\n');
  git('origin', 'init', '--quiet', '--initial-branch=main');
  git('origin', 'add', '.');
  git('origin', 'commit', '--quiet', '-m', 'Start');
  await rename(join(workdir, 'origin'), join(around, 'origin'));
  git('', 'clone', '--quiet', join(around, 'origin'), 'web');
  git('web', 'checkout', '--quiet', '-b', 'feature/cart');
  git('web', 'mv', 'src/old.ts', 'src/new.ts');
  await put('web/README.md', 'one\n2\nthree\nfour\nfive\n');
  git('web', 'commit', '--quiet', '-am', 'Rename\n\nWith a reason.');
  await put('web/README.md', 'one\n2\nthree\nfour\n5\n');
  await put('web/src/fresh.ts', 'fresh\n');
  await put('web/dist/out.js', 'built\n');
  await put('web/debug.log', 'log\n');
  return { first: git('web', 'rev-parse', 'main'), second: git('web', 'rev-parse', 'HEAD') };
}

describe('what stays inside', () => {
  it('takes no path that leads out by itself', () => {
    const parse = (path: string) =>
      WorkspaceRequest.safeParse({
        ...{ type: 'workspace.request', requestId: TURN, maxSeconds: 1 },
        task: { kind: 'list', path },
      }).success;
    for (const path of ['/etc', '..', '../x', 'a/../b', 'a/..', './a', 'a//b', 'a/', 'a\0b']) {
      expect(parse(path), path).toBe(false);
    }
    for (const path of ['', 'a', '.env', '..a', 'a/...', 'a b/ü']) expect(parse(path), path).toBe(true);
  });

  it('follows links within the workspace only', async () => {
    await put('docs/guide.md', 'guide');
    await symlink('docs/guide.md', join(workdir, 'inside.md'));
    await symlink('../outside.txt', join(workdir, 'out.txt'));
    await symlink(around, join(workdir, 'up'));
    await symlink('loop', join(workdir, 'loop'));
    expect(await text('inside.md')).toBe('guide');
    expect(await problem({ kind: 'file', path: 'out.txt' })).toBe('not_allowed');
    expect(await problem({ kind: 'file', path: 'up/outside.txt' })).toBe('not_allowed');
    expect(await problem({ kind: 'list', path: 'up' })).toBe('not_allowed');
    expect(await problem({ kind: 'file', path: 'loop' })).toBe('not_allowed');
    const { entries } = await get({ kind: 'list', path: '' });
    expect(Object.fromEntries(entries.map(({ name, kind, bytes }) => [name, [kind, bytes]]))).toEqual({
      docs: ['directory', null],
      'inside.md': ['file', 5],
      loop: ['link', null],
      'out.txt': ['link', null],
      up: ['link', null],
    });
  });

  it('never shows the files of the runtime and of git, whatever the way there', async () => {
    await put('.yoke/harness/claude/login.json', 'login');
    await put('web/file.txt');
    git('web', 'init', '--quiet');
    await symlink('.yoke/harness', join(workdir, 'home'));
    await symlink('.git', join(workdir, 'web/internals'));
    expect(await names('')).toEqual(['web', 'home']);
    expect(await names('web')).toEqual(['file.txt', 'internals']);
    for (const path of [
      '.yoke/harness/claude/login.json',
      'home/claude/login.json',
      'web/.git/config',
      'web/internals/config',
    ]) {
      expect(await problem({ kind: 'file', path }), path).toBe('not_allowed');
    }
    expect(await problem({ kind: 'list', path: '.yoke' })).toBe('not_allowed');
    expect((await get({ kind: 'search', text: 'login' })).paths).toEqual([]);
    expect((await get({ kind: 'search', text: 'config', ignored: true })).paths).toEqual([]);
  });

  it('keeps them out of the history, when the workspace itself is a repository', async () => {
    await put('.yoke/login.json', 'login');
    await put('app.ts');
    git('', 'init', '--quiet', '--initial-branch=main');
    const range = { kind: 'head_to_files' } as const;
    const { files } = await get({ kind: 'compare', repository: '', range });
    expect(files.map(({ path }) => path)).toEqual(['app.ts']);
    expect((await get({ kind: 'overview' })).repositories).toMatchObject([
      { path: '', branch: 'main', commit: null, base: null, uncommitted: 1, branches: [], unpushed: [] },
    ]);
    expect(await problem({ kind: 'diff', repository: '', range, path: '.yoke/login.json' })).toBe(
      'not_allowed',
    );
    git('', 'add', '--all');
    git('', 'commit', '--quiet', '-m', 'Everything');
    const commit = git('', 'rev-parse', 'HEAD');
    expect(await problem({ kind: 'file', path: '.yoke/login.json', commit })).toBe('not_allowed');
    expect((await get({ kind: 'search', text: 'login' })).paths).toEqual([]);
    expect((await get({ kind: 'commit', repository: '', commit })).total).toBe(1);
    expect(await problem({ kind: 'log', repository: '', path: '.yoke/login.json' })).toBe('not_allowed');
  });

  it('opens files only, and does not wait for a pipe', async () => {
    await put('docs/a');
    execFileSync('mkfifo', [join(workdir, 'pipe')]);
    expect(await problem({ kind: 'file', path: 'pipe' })).toBe('wrong_kind');
    expect(await problem({ kind: 'file', path: 'docs' })).toBe('wrong_kind');
    expect(await problem({ kind: 'list', path: 'docs/a' })).toBe('wrong_kind');
    expect(await problem({ kind: 'file', path: 'gone' })).toBe('not_found');
    expect(await problem({ kind: 'file', path: 'docs/a/b' })).toBe('not_found');
  });

  it('masks known secrets, also across the edge of a part', async () => {
    const before = 'x'.repeat(FILE_CHUNK_BYTES - 5);
    await put('settings.txt', `${before}${SECRET}after`);
    const first = await get({ kind: 'file', path: 'settings.txt' });
    const second = await get({ kind: 'file', path: 'settings.txt', offset: FILE_CHUNK_BYTES });
    const all = Buffer.concat([first, second].map(({ data }) => Buffer.from(data, 'base64'))).toString();
    expect(all).toBe(`${before}${'*'.repeat(SECRET.length)}after`);
    expect(first.bytes).toBe(all.length);

    git('', 'init', '--quiet');
    const diff = await get({
      ...{ kind: 'diff', repository: '', range: { kind: 'head_to_files' }, path: 'settings.txt' },
    });
    expect(diff.text).not.toContain(SECRET);
  });
});

describe('files', () => {
  it('pages a large folder, with folders first', async () => {
    await mkdir(join(workdir, 'many/z'), { recursive: true });
    for (let at = 0; at < MAX_DIRECTORY_PAGE + 5; at++)
      await writeFile(join(workdir, `many/f${String(at)}`), '');
    const first = await get({ kind: 'list', path: 'many' });
    expect(first).toMatchObject({ total: MAX_DIRECTORY_PAGE + 6, nextOffset: MAX_DIRECTORY_PAGE });
    expect(first.entries.slice(0, 4).map(({ name }) => name)).toEqual(['z', 'f0', 'f1', 'f2']);
    const second = await get({ kind: 'list', path: 'many', offset: MAX_DIRECTORY_PAGE });
    expect([second.entries.length, second.nextOffset]).toEqual([6, null]);
  });

  it('marks what git says, and hides what it ignores', async () => {
    await repository();
    const { entries } = await get({ kind: 'list', path: 'web' });
    expect(entries.map(({ name, mark }) => [name, mark])).toEqual([
      ['src', 'untracked'],
      ['.gitignore', null],
      ['README.md', 'modified'],
    ]);
    expect(await names('web', true)).toEqual(['dist', 'src', '.gitignore', 'debug.log', 'README.md']);
    expect(await names('web/dist')).toEqual([]);
    expect(await names('web/dist', true)).toEqual(['out.js']);
    const [web] = (await get({ kind: 'list', path: '' })).entries;
    expect(web).toMatchObject({ name: 'web', repository: true, mark: null });
  });

  it('searches in paths, the best first', async () => {
    await repository();
    await put('notes/fresh/other.txt');
    expect(await get({ kind: 'search', text: 'FRESH' })).toEqual({
      kind: 'search',
      paths: ['web/src/fresh.ts', 'notes/fresh/other.txt'],
      truncated: false,
    });
    expect((await get({ kind: 'search', text: 'out.js' })).paths).toEqual([]);
    expect((await get({ kind: 'search', text: 'out.js', ignored: true })).paths).toEqual(['web/dist/out.js']);
  });

  it('reads parts of a file, and says what it is', async () => {
    const { first } = await repository();
    const file = await get({ kind: 'file', path: 'web/README.md', offset: 4, length: 3 });
    expect(file).toMatchObject({ bytes: 19, offset: 4, fileKind: 'markdown', mediaType: 'text/markdown' });
    expect(file.repository).toEqual({ path: 'web', file: 'README.md' });
    expect(Buffer.from(file.data, 'base64').toString()).toBe('2\nt');
    expect((await get({ kind: 'file', path: 'web/README.md', offset: 100 })).data).toBe('');
    expect(await text('web/README.md', first)).toBe('one\ntwo\nthree\nfour\nfive\n');
    // It is not in the working tree any more.
    expect(await text('web/src/old.ts', first)).toContain('a = 1');
    expect(await problem({ kind: 'file', path: 'web/src/fresh.ts', commit: first })).toBe('not_found');
    expect(await problem({ kind: 'file', path: 'notes.txt', commit: first })).toBe('no_repository');
  });

  it('returns the bytes of an old version as they were', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0, 0xff, 0xfe, 10, 10]);
    await put('app/raw', bytes);
    git('app', 'init', '--quiet');
    git('app', 'add', '.');
    git('app', 'commit', '--quiet', '-m', 'Raw');
    const commit = git('app', 'rev-parse', 'HEAD');
    const { data, fileKind } = await get({ kind: 'file', path: 'app/raw', commit });
    expect([data, fileKind]).toEqual([bytes.toString('base64'), 'binary']);
  });
});

describe('history', () => {
  it('describes the repositories', async () => {
    const { first, second } = await repository();
    const { directory, repositories } = await get({ kind: 'overview' });
    expect(directory).toMatch(/workspace$/);
    expect(repositories).toMatchObject([
      {
        ...{ path: 'web', name: 'web', branch: 'feature/cart', commit: second, base: 'main', uncommitted: 2 },
        branches: [
          { name: 'feature/cart', published: false, ahead: 1, behind: 0, unpushed: 1, subject: 'Rename' },
          { name: 'main', commit: first, published: true, ahead: 0, behind: 0, unpushed: 0 },
        ].sort((a) => (a.name === 'main' ? 1 : -1)),
        ...{ remoteBranches: [], unpushed: [{ commit: second, subject: 'Rename', author: 'Ada' }] },
      },
    ]);
  });

  it('pages the log, of a branch or of a file that was renamed', async () => {
    const { first, second } = await repository();
    const log = (more: object) => get({ kind: 'log', repository: 'web', ...more });
    const page = await log({ limit: 1 });
    expect(page).toMatchObject({ commits: [{ commit: second }], nextOffset: 1 });
    expect(await log({ limit: 1, offset: 1 })).toMatchObject({
      commits: [{ commit: first }],
      nextOffset: null,
    });
    expect((await log({ revision: 'main' })).commits.map(({ commit }) => commit)).toEqual([first]);
    expect((await log({ path: 'src/new.ts' })).commits.map(({ commit }) => commit)).toEqual([second, first]);
    expect((await log({ path: '*.md' })).commits).toEqual([]);
    expect(await problem({ kind: 'log', repository: 'web', revision: 'gone' })).toBe('no_commit');
    expect(await problem({ kind: 'log', repository: '' })).toBe('no_repository');
  });

  it('shows a commit with its renames, also the first one', async () => {
    const { first, second } = await repository();
    expect(await get({ kind: 'commit', repository: 'web', commit: second })).toEqual({
      kind: 'commit',
      commit: expect.objectContaining({
        ...{ commit: second, parents: [first], subject: 'Rename', message: 'Rename\n\nWith a reason.' },
      }) as unknown,
      total: 2,
      files: [
        {
          path: 'README.md',
          previousPath: null,
          change: 'modified',
          binary: false,
          additions: 1,
          deletions: 1,
        },
        {
          path: 'src/new.ts',
          previousPath: 'src/old.ts',
          change: 'renamed',
          binary: false,
          additions: 0,
          deletions: 0,
        },
      ],
    });
    const start = await get({ kind: 'commit', repository: 'web', commit: first });
    expect(start.files.map(({ path, change }) => [path, change])).toEqual([
      ['.gitignore', 'added'],
      ['README.md', 'added'],
      ['src/old.ts', 'added'],
    ]);
    expect(await problem({ kind: 'commit', repository: 'web', commit: 'a'.repeat(40) })).toBe('no_commit');
  });

  it('compares the files, the last commit and the base', async () => {
    await repository();
    const paths = async (kind: 'base_to_files' | 'base_to_head' | 'head_to_files') =>
      (await get({ kind: 'compare', repository: 'web', range: { kind } })).files.map(({ path }) => path);
    expect(await paths('base_to_files')).toEqual(['README.md', 'src/fresh.ts', 'src/new.ts']);
    expect(await paths('base_to_head')).toEqual(['README.md', 'src/new.ts']);
    expect(await paths('head_to_files')).toEqual(['README.md', 'src/fresh.ts']);
  });

  it('shows the changes of one file', async () => {
    const { second } = await repository();
    const diff = (path: string, range: object, previousPath: string | null = null) =>
      get({ kind: 'diff', repository: 'web', path, previousPath, range: range as { kind: 'head_to_files' } });
    expect((await diff('README.md', { kind: 'head_to_files' })).text).toMatch(/^@@.*@@[^]*\n-five\n\+5$/);
    expect((await diff('src/fresh.ts', { kind: 'head_to_files' })).text).toBe('@@ -0,0 +1 @@\n+fresh');
    expect(await diff('src/new.ts', { kind: 'commit', commit: second }, 'src/old.ts')).toMatchObject({
      ...{ text: '', binary: false, truncated: false },
    });
    expect(
      await problem({
        ...{ kind: 'diff', repository: 'web', path: 'src/new.ts', range: { kind: 'head_to_files' } },
      }),
    ).toBe('not_found');
    await put('web/picture', Buffer.from([1, 0, 2]));
    expect(await diff('picture', { kind: 'head_to_files' })).toMatchObject({ binary: true, text: '' });
    await put('web/long', 'a line of text\n'.repeat(60_000));
    const long = await diff('long', { kind: 'head_to_files' });
    expect(long.truncated).toBe(true);
    expect(long.text.endsWith('\n+a line of text')).toBe(true);
  });
});

describe('artifacts', () => {
  const after = (max: number | null = 1024 * 1024) => workspace.afterTurn(TURN, max, 30_000);

  it('keeps what is new in the outputs, once', async () => {
    await put('outputs/report.md', `# Report ${SECRET}`);
    await put('outputs/charts/a.svg', '<svg/>');
    await put('outputs/.cache', 'x');
    await put('outputs/huge', Buffer.alloc(2 * 1024 * 1024));
    await symlink('../../outside.txt', join(workdir, 'outputs/link'));
    await link(join(workdir, 'outputs/report.md'), join(workdir, 'copy.md'));
    expect(await after()).toMatchObject({ repositories: [] });
    expect(taken.map(({ path }) => path)).toEqual(['outputs/charts/a.svg', 'outputs/report.md']);
    expect(taken[1]?.content.toString()).toBe(`# Report ${'*'.repeat(SECRET.length)}`);
    await after();
    expect(taken).toHaveLength(2);
    await put('outputs/report.md', 'A second report');
    await after(null);
    expect(taken).toHaveLength(2);
    await after();
    expect(taken.map(({ path }) => path).slice(2)).toEqual(['outputs/report.md']);
  });

  it('sends a file in parts, and again after a lost answer', async () => {
    const content = Buffer.alloc(FILE_CHUNK_BYTES * 2 + 7, 'abc');
    await put('web/out.txt', content);
    lose = 1;
    const outcome = await workspace.answer({
      task: { kind: 'keep', path: 'out.txt', title: 'The output', turnId: TURN },
      maxSeconds: 30,
    });
    expect(outcome).toMatchObject({ ok: true, answer: { kind: 'keep', artifact: { path: 'web/out.txt' } } });
    expect(taken).toHaveLength(1);
    expect(taken[0]?.title).toBe('The output');
    expect(taken[0]?.content.equals(content)).toBe(true);
  });

  it('keeps nothing from outside', async () => {
    const keep = (path: string) =>
      workspace.answer({ task: { kind: 'keep', path, title: null, turnId: TURN }, maxSeconds: 30 });
    await put('.yoke/login', 'login');
    for (const path of [join(around, 'outside.txt'), '/etc/passwd', join(workdir, '.yoke/login')]) {
      expect(await keep(path), path).toMatchObject({ ok: false, problem: 'not_allowed' });
    }
    expect(await keep('gone')).toMatchObject({ ok: false, problem: 'not_found' });
    expect(taken).toEqual([]);
  });
});

it('answers a few at a time, and refuses more than can wait', async () => {
  await put('a');
  const outcomes = await Promise.all(Array.from({ length: 60 }, () => ask({ kind: 'list', path: '' })));
  const good = outcomes.filter(({ ok }) => ok).length;
  expect(good).toBe(36);
  expect(outcomes.find(({ ok }) => !ok)).toMatchObject({ problem: 'busy' });
  expect(await ask({ kind: 'list', path: '' })).toMatchObject({ ok: true });
});

it('says when the machine may not read a file', async () => {
  await put('locked');
  await chmod(join(workdir, 'locked'), 0);
  expect(await problem({ kind: 'file', path: 'locked' })).toBe('not_allowed');
});
