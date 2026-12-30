import type { PullRequest, PullRequestAsk, RepositoryChanges } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { runPullRequestCommand } from './pull-request-command.ts';

const changes: RepositoryChanges = {
  ...{ branch: 'yoke/cart', commit: 'a'.repeat(40), base: 'main', published: true },
  counts: { files: 1, additions: 1, deletions: 0, uncommitted: 0, ahead: 1, behind: 0, unpushed: 0 },
  ...{ files: [], commits: [] },
};
const open: PullRequest = {
  ...{ number: 3, url: 'https://git.example.test/acme/web/pull/3', title: 'Cart', state: 'open' },
  ...{ draft: false, checks: 'passing', head: 'yoke/cart', base: 'main' },
  refreshedAt: '2026-01-01T00:00:00.000Z',
};

async function call(line: string[], pullRequest: PullRequest | null = open) {
  const asked: PullRequestAsk[] = [];
  const [command = '', ...args] = line;
  const result = await runPullRequestCommand(
    { command, args, cwd: '/', stdin: null },
    {
      fullName: 'acme/web',
      names: ['acme/web'],
      url: 'https://git.example.test/acme/web',
      changes: () => Promise.resolve(changes),
    },
    (ask) => {
      asked.push(ask);
      return Promise.resolve({ ok: true, pullRequest, created: ask.kind === 'create' });
    },
  );
  if ('other' in result) return { other: true, code: null, stdout: '', stderr: '', asked };
  return { ...result, other: false, asked };
}

describe('the commands for a pull request', () => {
  it('takes what agents write', async () => {
    const wanted = { kind: 'create', title: 'Cart', body: 'New', base: 'next', draft: true, changes };
    for (const line of [
      ['gh', 'pr', 'create', '--title', 'Cart', '--body=New', '-B', 'next', '--draft', '--head', 'yoke/cart'],
      ['gh', 'pr', 'new', '-t', 'Cart', '-b', 'New', '--base', 'next', '-d', '-R', 'acme/web'],
      ['glab', 'mr', 'create', '-t', 'Cart', '-d', 'New', '-b', 'next', '--draft', '-y'],
    ]) {
      const { asked, code, stdout } = await call(line);
      expect(asked).toEqual([wanted]);
      expect([code, stdout]).toEqual([0, `${open.url}\n`]);
    }
    const { asked, stderr } = await call(['gh', 'pr', 'create', '--fill', '--label', 'bug']);
    expect(asked).toEqual([{ kind: 'create', base: null, changes }]);
    expect(stderr).toContain('left out: --label');
  });

  it('says what it cannot do', async () => {
    const refused = [
      ['gh', 'pr', 'create', '--head', 'other'],
      ['gh', 'pr', 'create', '-R', 'acme/other'],
      ['gh', 'pr', 'create', '--no-such-option'],
      ['gh', 'pr', 'create', '--dry-run'],
      ['gh', 'pr', 'view', '--json', 'nothing'],
    ];
    for (const line of refused) {
      const { code, asked } = await call(line);
      expect(code, line.join(' ')).toBe(2);
      expect(asked.filter(({ kind }) => kind === 'create')).toEqual([]);
    }
    expect(await call(['gh', 'pr', 'view', '9'])).toMatchObject({ code: 1 });
    expect(await call(['gh', 'pr', 'view'], null)).toMatchObject({ code: 1, stdout: '' });
    for (const line of [
      ['pr', 'merge'],
      ['issue', 'list'],
      ['api', 'user'],
    ]) {
      expect(await call(['gh', ...line])).toMatchObject({ other: true, asked: [] });
    }
  });

  it('shows the one that there is', async () => {
    expect(await call(['gh', 'pr', 'view'])).toMatchObject({
      stdout: expect.stringContaining('checks:\tpassing') as string,
    });
    expect(await call(['gh', 'pr', 'view', open.url, '--json', 'number,state'])).toMatchObject({
      stdout: '{"number":3,"state":"OPEN"}\n',
    });
    expect(await call(['gh', 'pr', 'list', '--head', 'yoke/cart', '--json', 'url'])).toMatchObject({
      stdout: `[{"url":"${open.url}"}]\n`,
    });
    expect(await call(['gh', 'pr', 'list', '--json', 'url'], null)).toMatchObject({ stdout: '[]\n' });
    expect(await call(['glab', 'mr', 'list'])).toMatchObject({ stdout: '3\tCart\tyoke/cart\topen\n' });
    expect(await call(['gh', 'auth', 'status'])).toMatchObject({ code: 0, asked: [] });
  });

  it('says that others of the repository are not among them', async () => {
    const others = 'Others of acme/web are not listed here.\n';
    const none = `This session has no pull request yet. ${others}`;
    expect(await call(['gh', 'pr', 'list'])).toMatchObject({ stderr: others });
    expect(await call(['gh', 'pr', 'list'], null)).toMatchObject({ code: 0, stdout: '', stderr: none });
    expect(await call(['gh', 'pr', 'list', '--json', 'url'], null)).toMatchObject({ stderr: none });
    for (const args of [[], ['1'], ['--json', 'url']]) {
      expect(await call(['gh', 'pr', 'view', ...args], null)).toMatchObject({
        ...{ code: 1, stdout: '' },
        stderr: 'gh: this session has no pull request yet, and others of acme/web cannot be seen here\n',
      });
    }
    // A script that reads one field of the one that it has gets nothing else.
    expect(await call(['gh', 'pr', 'view', '--json', 'url'])).toMatchObject({ stderr: '' });
  });
});
