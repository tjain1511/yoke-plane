import type { SessionListItem } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { listed, projects, sessions } from '../../../demo/demo-data.ts';
import { groupByDay, groupByProject, type SessionGroup } from './session-groups.ts';

const [example] = sessions(0).map(listed);
if (!example) throw new Error('no example session');
const at = (title: string, when: Date): SessionListItem => ({
  ...example,
  title,
  lastActivityAt: when.toISOString(),
});
const shape = (groups: SessionGroup[]) =>
  groups.map(({ label, sessions: inGroup }) => [label, inGroup.map(({ title }) => title)]);

describe('by day', () => {
  it('counts calendar days and not hours, and leaves out empty groups', () => {
    // Shortly after midnight, where the browser is.
    const now = new Date(2026, 2, 12, 0, 30);
    const groups = groupByDay(
      [
        // The clock of the server can be ahead.
        at('ahead', new Date(2026, 2, 12, 0, 31)),
        at('now', new Date(2026, 2, 12, 0, 10)),
        at('an hour ago', new Date(2026, 2, 11, 23, 30)),
        at('all of yesterday', new Date(2026, 2, 11, 0, 0)),
        at('two days ago', new Date(2026, 2, 10, 23, 59)),
        at('a week ago', new Date(2026, 2, 5, 0, 0)),
        at('before that', new Date(2026, 2, 4, 23, 59)),
      ],
      now.getTime(),
    );
    expect(shape(groups)).toEqual([
      ['Today', ['ahead', 'now']],
      ['Yesterday', ['an hour ago', 'all of yesterday']],
      ['Previous 7 days', ['two days ago', 'a week ago']],
      ['Older', ['before that']],
    ]);
    expect(shape(groupByDay([at('old', new Date(2020, 0, 1))], now.getTime()))).toEqual([['Older', ['old']]]);
    expect(groupByDay([], now.getTime())).toEqual([]);
  });
});

it('by project puts the one with the newest activity first and keeps the order inside', () => {
  const [website, platform] = projects(0);
  if (!website || !platform) throw new Error('no example projects');
  const inProject = (title: string, projectId: string) => ({ ...example, title, projectId });
  const list = [
    inProject('a', platform.id),
    inProject('b', website.id),
    inProject('c', platform.id),
    inProject('d', 'gone'),
  ];
  expect(shape(groupByProject(list, [website, platform]))).toEqual([
    ['Platform', ['a', 'c']],
    ['Website', ['b']],
    ['Project', ['d']],
  ]);
});
