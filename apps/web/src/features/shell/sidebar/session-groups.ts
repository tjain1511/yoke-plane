import type { Project, SessionListItem } from '@yoke/contracts';

export interface SessionGroup {
  key: string;
  label: string;
  sessions: SessionListItem[];
}

const DAY = 86_400_000;
const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0);

/** How many calendar days ago, in the time zone of the browser. Rounded, because a day can have 23 hours. */
const daysAgo = (at: string, now: number) =>
  Math.round((startOfDay(now) - startOfDay(new Date(at).getTime())) / DAY);

const DAYS = [
  { label: 'Today', until: 0 },
  { label: 'Yesterday', until: 1 },
  { label: 'Previous 7 days', until: 7 },
  { label: 'Older', until: Infinity },
];

/** Keeps the order inside a group, and leaves out empty ones. */
export const groupByDay = (sessions: SessionListItem[], now: number): SessionGroup[] =>
  DAYS.map(({ label, until }, index) => {
    const after = DAYS[index - 1]?.until ?? -Infinity;
    return {
      key: label,
      label,
      sessions: sessions.filter(({ lastActivityAt }) => {
        const days = daysAgo(lastActivityAt, now);
        return days > after && days <= until;
      }),
    };
  }).filter((group) => group.sessions.length > 0);

/** The project with the newest activity first. */
export function groupByProject(sessions: SessionListItem[], projects: Project[]): SessionGroup[] {
  const names = new Map(projects.map(({ id, name }) => [id, name]));
  const groups = new Map<string, SessionGroup>();
  for (const session of sessions) {
    const key = session.projectId;
    const group = groups.get(key) ?? { key, label: names.get(key) ?? 'Project', sessions: [] };
    group.sessions.push(session);
    groups.set(key, group);
  }
  return [...groups.values()];
}
