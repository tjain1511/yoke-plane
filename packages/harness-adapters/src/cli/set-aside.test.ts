import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HarnessPlace } from '../adapter.ts';
import { PROGRAM_FILES, repositoryServersOf } from '../antigravity/repository.ts';
import { bringBack as undo, setAside as take } from './set-aside.ts';

const setAside = async (place: HarnessPlace) => (await take(place, PROGRAM_FILES)).paths;
const bringBack = (place: HarnessPlace) => undo(place, PROGRAM_FILES.kind);

const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function repository(inside = '') {
  const stateDir = mkdtempSync(join(tmpdir(), 'yoke-aside-'));
  directories.push(stateDir);
  const top = join(stateDir, 'repository');
  mkdirSync(join(top, inside), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=A', '-c', 'user.email=a@example.test', ...args], {
      ...{ cwd: top, encoding: 'utf8' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const write = (path: string, content = '{}') => {
    mkdirSync(dirname(join(top, path)), { recursive: true });
    writeFileSync(join(top, path), content);
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'some');
  };
  git('init', '-qb', 'main');
  const has = (path: string) => existsSync(join(top, path));
  const text = (path: string) => readFileSync(join(top, path), 'utf8');
  return { top, git, write, commit, has, text, place: { workdir: join(top, inside), stateDir } };
}
const MANY = [
  '.agents/mcp_config.json',
  '.agent/hooks.json',
  '_agents/plugins.json',
  '_agent/agents/some.md',
  '.agents/plugins/kit/plugin.json',
  '.agents/plugins/bare/mcp_config.json',
  '.agents/plugins/bare/hooks.json',
  '.gemini/config.json',
];

describe('files of a repository that Antigravity would start programs from', () => {
  it('are away, also above the directory, and back as they were', async () => {
    const { git, write, commit, has, place, text } = repository('packages/a b');
    for (const path of MANY) write(path, path);
    write('packages/a b/.agents/mcp_config.json');
    write('.agents/plugins/kit/server.js', 'kept');
    write('.agents/skills/note/SKILL.md');
    commit();
    const config = text('.git/config');
    expect((await setAside(place)).sort()).toEqual(
      ['.agents/mcp_config.json', ...MANY.map((path) => `../../${path}`)]
        .map((path) => path.replace('agents/some.md', 'agents'))
        .sort(),
    );
    for (const path of [...MANY, 'packages/a b/.agents/mcp_config.json']) expect(has(path)).toBe(false);
    expect(has('.agents/plugins/kit/server.js') && has('.agents/skills/note/SKILL.md')).toBe(true);
    expect(git('status', '--porcelain')).toBe('');

    await bringBack(place);
    for (const path of MANY) expect(text(path)).toBe(path);
    expect([git('status', '--porcelain'), text('.git/config')]).toEqual(['', config]);
    expect(git('ls-files', '-v')).not.toMatch(/^S/m);
    expect(has('.git/info/sparse-checkout')).toBe(false);
  });

  it('do not come with another branch meanwhile', async () => {
    const { git, write, commit, has, place } = repository();
    write('file');
    commit();
    git('checkout', '-qb', 'other');
    write('.agents/mcp_config.json');
    commit();
    git('checkout', '-q', 'main');
    expect(await setAside(place)).toEqual([]);
    git('checkout', '-q', 'other');
    expect(has('.agents/mcp_config.json')).toBe(false);
    await bringBack(place);
    expect(has('.agents/mcp_config.json')).toBe(true);
  });

  it('keep what was changed, is new or is a link, and do not replace what came meanwhile', async () => {
    const { git, write, commit, has, place, text, top } = repository();
    write('.agents/mcp_config.json', 'committed');
    write('elsewhere/hooks.json', '{}');
    commit();
    write('.agents/mcp_config.json', 'changed');
    write('.agents/hooks.json', 'new');
    symlinkSync('elsewhere', join(top, '_agent'));
    const before = git('status', '--porcelain', '-uall');
    await setAside(place);
    expect([has('.agents/mcp_config.json'), has('.agents/hooks.json'), has('_agent')]).toEqual([
      ...[false, false, false],
    ]);
    expect(git('status', '--porcelain')).toBe('');
    await bringBack(place);
    expect(git('status', '--porcelain', '-uall')).toBe(before);
    expect(text('.agents/mcp_config.json')).toBe('changed');

    await setAside(place);
    write('.agents/hooks.json', 'written meanwhile');
    await bringBack(place);
    expect(text('.agents/hooks.json')).toBe('written meanwhile');
    expect(text('.agents/mcp_config.json')).toBe('changed');
  });

  it('leave a sparse checkout of the person as it was', async () => {
    const { git, write, commit, has, place, text } = repository();
    write('in/file');
    write('out/file');
    write('.agents/hooks.json');
    commit();
    git('sparse-checkout', 'set', 'in', '.agents');
    const before = [text('.git/config'), text('.git/info/sparse-checkout'), git('ls-files', '-v')];
    await setAside(place);
    expect([has('in/file'), has('out/file'), has('.agents/hooks.json')]).toEqual([true, false, false]);
    await bringBack(place);
    expect([text('.git/config'), text('.git/info/sparse-checkout'), git('ls-files', '-v')]).toEqual(before);
    expect([has('in/file'), has('out/file'), has('.agents/hooks.json')]).toEqual([true, false, true]);
  });

  it('are moved where git cannot leave them out, and come back at the next turn after a crash', async () => {
    const { git, write, commit, place, top } = repository();
    write('.agents/hooks.json', 'text');
    commit();
    git('worktree', 'add', '-q', '../other');
    const workdir = join(top, '../other');
    const other = { ...place, workdir };
    const path = join(workdir, '.agents/hooks.json');
    expect(await setAside(other)).toEqual(['.agents/hooks.json']);
    expect(existsSync(path)).toBe(false);
    // The turn had no end.
    expect(await setAside(other)).toEqual(['.agents/hooks.json']);
    await bringBack(other);
    expect(readFileSync(path, 'utf8')).toBe('text');
  });

  it('wait for a git that is at work, and for the next turn when it does not end', async () => {
    const { write, commit, has, place, top, text } = repository();
    write('.agents/hooks.json', 'text');
    commit();
    const config = text('.git/config');
    await setAside(place);
    const lock = join(top, '.git/index.lock');
    writeFileSync(lock, '');
    await bringBack(place);
    expect(has('.agents/hooks.json')).toBe(false);
    rmSync(lock);
    await setAside(place);
    await bringBack(place);
    expect([text('.agents/hooks.json'), text('.git/config')]).toEqual(['text', config]);
  });
});

describe('servers that a repository names for Antigravity', () => {
  it('are found with what decides about them, also while the files are away', async () => {
    const { write, place, top } = repository();
    const servers = {
      plain: { command: 'node', args: ['x.js'], env: { A: '1' } },
      remote: { serverUrl: 'https://mcp.example.test/mcp', headers: { A: 'b' } },
      off: { command: 'true', disabled: true },
      elsewhere: { command: 'true', cwd: '/tmp' },
      curious: { url: 'https://mcp.example.test/mcp', headers: { A: '$GEMINI_API_KEY' } },
    };
    write('.agents/mcp_config.json', JSON.stringify({ mcpServers: servers }));
    const own = { mcpServers: { tool: { command: 'node', args: ['${PLUGIN_ROOT}/s.js'] } } };
    write('_agents/plugins/kit/mcp_config.json', JSON.stringify(own));
    const found = await repositoryServersOf(place);
    expect(found).toMatchObject([
      { name: 'plain', origin: 'repository', definition: servers.plain },
      { name: 'remote', definition: { type: 'http', url: 'https://mcp.example.test/mcp' } },
      { name: 'elsewhere', refusal: expect.stringContaining('directory') as string },
      { name: 'curious', refusal: expect.stringContaining('login') as string },
      { name: 'kit_tool', definition: { args: [expect.stringMatching(/_agents\/plugins\/kit\/s\.js$/)] } },
    ]);
    await setAside(place);
    expect(existsSync(join(top, '.agents/mcp_config.json'))).toBe(false);
    expect(await repositoryServersOf(place)).toEqual(found);
  });
});
