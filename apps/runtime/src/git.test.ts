import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { git } from './git.ts';
import { ProgressReport } from './repository.ts';

const says = (text: string, code: number, onProgress: (line: string) => void) =>
  git(tmpdir(), ['-c', `alias.say=!printf '${text}' >&2; exit ${String(code)} #`, 'say'], { onProgress });

it('passes on how far git is, and leaves it out of what a failure says', async () => {
  const lines: string[] = [];
  const text = [
    'Cloning into something...\\n',
    'remote: Counting objects:  50%% (1/2)\\r',
    'Receiving objects:   7%% (7/100)\\r',
    'Receiving objects: 100%% (100/100), 2.00 KiB | 2.00 MiB/s, done.\\n',
    'fatal: early EOF',
  ].join('');
  await expect(says(text, 1, (line) => lines.push(line))).rejects.toMatchObject({
    problem: 'unreachable',
    output: 'fatal: early EOF',
  });
  expect(lines.filter((line) => line.startsWith('Receiving'))).toHaveLength(2);
});

it('reports a clone that takes longer, in steps', async () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  const told: unknown[] = [];
  const report = new ProgressReport(
    (progress) => {
      told.push([progress.phase, progress.percent]);
      return Promise.resolve();
    },
    () => undefined,
  );
  const at = (ms: number, read: () => void) => {
    now.mockReturnValue(ms);
    read();
  };
  const history = report.reader('history');
  const line = (percent: number) => () => {
    history(`Receiving objects: ${String(percent)}% (1/2)`);
  };
  at(500, line(10));
  at(1_100, line(20));
  at(1_500, line(60));
  at(2_200, line(22));
  at(2_300, line(70));
  at(9_000, () => {
    report.reader('files')('remote: Total 3');
  });
  now.mockRestore();
  await report.sent;
  expect(told).toEqual([
    ['history', 20],
    ['history', 70],
    ['files', null],
  ]);
});
