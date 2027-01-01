import type {
  Activity,
  ActivityOutput,
  BackgroundProcess,
  Session,
  StoredSessionEvent,
} from '@yoke/contracts';
import { LIMITS, machine, PROJECT_ID, timestamps, TURN_ID, USER_ID } from './demo-data.ts';

/**
 * Sessions in which something runs next to the agent. They have no place in the list, so that it stays
 * as short as a person's own: open them by their address.
 */
const id = (group: string, number: number) =>
  `00000000-0000-4000-8${group}-${String(number).padStart(12, '0')}`;
export const ACTIVITY_SESSION_IDS = {
  oneAgent: id('004', 21),
  threeAgents: id('004', 22),
  agentAsks: id('004', 23),
  command: id('004', 24),
  allDone: id('004', 25),
  questions: id('004', 36),
} as const;
type Name = keyof typeof ACTIVITY_SESSION_IDS;

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const turn = { v: 1, turnId: TURN_ID } as const;

/** Writes down what one agent or command does, the way a harness reports it. */
function recorder(now: number) {
  const at = timestamps(now);
  const agent = (key: string, title: string, sinceMs: number, change: Partial<Activity> = {}): Activity => ({
    ...{ id: key, turnId: TURN_ID, kind: 'subagent', title, detail: null, callId: null, parentId: null },
    ...{ reports: 'progress', stoppable: true, stopping: false, status: 'running', ending: null },
    ...{ exitCode: null, result: null, startedAt: at(-sinceMs), endedAt: null },
    ...change,
  });
  const command = (key: string, line: string, sinceMs: number, change: Partial<Activity> = {}) =>
    agent(key, line, sinceMs, { kind: 'background_command', detail: line, ...change });
  const is = (activity: Activity): StoredSessionEvent => ({ ...turn, type: 'activity.updated', activity });
  const ended = (activity: Activity, afterMs: number, change: Partial<Activity> = {}) =>
    is({
      ...{ ...activity, status: 'completed', ending: 'finished' },
      endedAt: new Date(Date.parse(activity.startedAt) + afterMs).toISOString(),
      ...change,
    });
  const says = (activity: Activity, text: string): StoredSessionEvent => ({
    ...{ ...turn, type: 'activity.message', activityId: activity.id },
    text,
  });
  const prints = (activity: Activity, tail: string): StoredSessionEvent => ({
    ...{ ...turn, type: 'activity.output', activityId: activity.id },
    tail,
  });
  const calls = (activity: Activity, callId: string, tool: string, args: unknown, text?: string) => {
    const call = { connector: 'claude-code', tool, arguments: args };
    const events: StoredSessionEvent[] = [
      { ...{ ...turn, type: 'tool.requested', callId, activityId: activity.id }, ...call },
    ];
    if (text !== undefined) events.push({ ...turn, type: 'tool.completed', callId, ok: true, text });
    return events;
  };
  return { at, agent, command, is, ended, says, prints, calls };
}

const started = (text: string): StoredSessionEvent[] => [
  { ...turn, type: 'turn.started' },
  { ...turn, type: 'message.delta', text },
];

const TEST_OUTPUT = [
  ' ✓ src/routes/login.test.ts (12 tests) 340ms',
  ' ✓ src/routes/sessions.test.ts (41 tests) 1204ms',
  ' ✓ src/lib/dates.test.ts (9 tests) 18ms',
  '',
  ' Test Files  23 passed | 61 to go',
  '',
].join('\n');

interface Scene {
  title: string;
  asks: string;
  events: (now: number) => StoredSessionEvent[];
  /** The agent has answered, and waits. */
  waiting?: boolean;
  answered?: string;
  asking?: boolean;
  over?: boolean;
}

const SCENES: Record<Name, Scene> = {
  oneAgent: {
    title: 'Find who still calls the old login',
    asks: 'Which code still calls the old login? Look through everything.',
    events: (now) => {
      const { agent, is, says, calls } = recorder(now);
      const finder = agent('a', 'Find callers of the old login', 74 * SECOND, {
        detail: 'Find every place that calls `loginLegacy`, also through re-exports. Report file and line.',
        ...{
          role: 'Explore',
          model: 'claude-haiku-4-5',
          tokens: 18_420,
          lastActivityAt: new Date(now).toISOString(),
        },
      });
      return [
        ...started('I let a subagent look, and read the new login meanwhile.'),
        is(finder),
        ...calls(finder, 'a1', 'Grep', { pattern: 'loginLegacy', path: 'apps' }, '7 matches in 4 files'),
        says(finder, 'Four files name it. **One** only re-exports it, so I follow that one too.'),
        ...calls(finder, 'a2', 'Bash', { command: 'git grep -n "from \'./auth\'" apps packages' }),
      ];
    },
  },
  threeAgents: {
    title: 'Review the billing change',
    asks: 'Review the billing change: correctness, security and tests.',
    events: (now) => {
      const { agent, is, ended, says, calls } = recorder(now);
      const correct = agent('a', 'Check the amounts and the rounding', 3 * MINUTE, {
        takesMessages: true,
      });
      const secure = agent('b', 'Look for security problems', 3 * MINUTE);
      const tests = agent('c', 'Run the tests of the billing module', 3 * MINUTE);
      return [
        ...started('Three subagents look at it from three sides.'),
        ...[correct, secure, tests].map(is),
        ...calls(correct, 'a1', 'Read', { file_path: 'src/billing/amounts.ts' }, '212 lines'),
        says(correct, 'Rounding happens twice: once per line and once for the sum.'),
        ...calls(secure, 'b1', 'Grep', { pattern: 'innerHTML|eval' }, 'No matches'),
        ...calls(tests, 'c1', 'Bash', { command: 'pnpm test billing' }, 'command not found: pnpm'),
        ended(tests, 41 * SECOND, {
          ...{ status: 'failed', result: 'The tests could not run: pnpm is not installed here.' },
        }),
        says(secure, 'Nothing dangerous in what a customer can send.'),
        ended(secure, 125 * SECOND, { result: 'Nothing dangerous in what a customer can send.' }),
        ...calls(correct, 'a2', 'Bash', { command: 'node scripts/compare-invoices.mjs --last 500' }),
      ];
    },
  },
  agentAsks: {
    title: 'Update the changelog',
    asks: 'Bring the changelog up to date.',
    asking: true,
    events: (now) => {
      const { at, agent, is, says } = recorder(now);
      const writer = agent('a', 'Write the changelog entries', 48 * SECOND);
      const call = {
        ...{ callId: 'a1', connector: 'claude-code', tool: 'Bash' },
        arguments: { command: 'git push origin changelog', description: 'Push the branch' },
      };
      return [
        ...started('A subagent writes the entries.'),
        is(writer),
        says(writer, 'Nine changes since 2.4 are worth an entry. I wrote them and want to push the branch.'),
        { ...turn, type: 'tool.requested', activityId: writer.id, ...call },
        {
          ...{ ...turn, type: 'approval.required' },
          approval: {
            ...{ ...call, id: id('009', 21), turnId: TURN_ID, activityId: writer.id, source: 'harness' },
            ...{ status: 'pending', expiresAt: at(9 * MINUTE), answeredAt: null },
          },
        },
      ];
    },
  },
  questions: {
    title: 'Keep the sessions of visitors',
    asks: 'Store the sessions of visitors somewhere else than in memory.',
    asking: true,
    events: (now) => {
      const { at } = recorder(now);
      const call = {
        ...{ callId: 'q1', connector: 'claude-code', tool: 'AskUserQuestion', arguments: {} },
      };
      return [
        ...started('Two things decide how I build this.'),
        { ...turn, type: 'tool.requested', ...call },
        {
          ...{ ...turn, type: 'approval.required' },
          approval: {
            ...{ ...call, id: id('009', 26), turnId: TURN_ID, source: 'harness' },
            ...{ status: 'pending', expiresAt: at(9 * MINUTE), answeredAt: null },
            questions: [
              {
                ...{ id: 'store', header: 'Store', question: 'Where should they be kept?', multiple: false },
                options: [
                  { label: 'PostgreSQL', description: 'Runs already, and a restart loses nothing.' },
                  { label: 'Redis', description: 'Faster, and one more service to look after.' },
                ],
              },
              {
                ...{ id: 'ends', header: null, question: 'What should end a session?', multiple: true },
                options: [
                  { label: 'A new password', description: null },
                  { label: '30 days without a visit', description: null },
                ],
              },
            ],
          },
        },
      ];
    },
  },
  command: {
    title: 'Run the long tests',
    asks: 'Start the dev server and run all tests, please.',
    waiting: true,
    answered: 'The server runs on port 5173, and all tests run in the background. I will look at the result.',
    events: (now) => {
      const { command, is, prints } = recorder(now);
      const server = command('a', 'pnpm dev --host', 6 * MINUTE);
      const tests = command('b', 'pnpm test --run', 5 * MINUTE + 12 * SECOND);
      return [
        { ...turn, type: 'turn.started' },
        is(server),
        prints(server, '  VITE ready in 412 ms\n\n  ➜  Local:   http://localhost:5173/\n'),
        is(tests),
        prints(tests, TEST_OUTPUT),
      ];
    },
  },
  allDone: {
    title: 'Compare two date libraries',
    asks: 'Compare the two date libraries for us.',
    over: true,
    answered:
      'Both can do what we need. The smaller one is **11 kB**, the other **74 kB**, so I took the smaller.',
    events: (now) => {
      const { agent, command, is, ended, says, prints, calls } = recorder(now);
      const first = agent('a', 'Read the documentation of the first library', 22 * MINUTE);
      const second = agent('b', 'Read the documentation of the second library', 22 * MINUTE);
      const build = command('c', 'pnpm build --analyze', 19 * MINUTE);
      const watch = command('d', 'pnpm dev', 18 * MINUTE);
      return [
        ...started('Two subagents read, and I measure.'),
        ...[first, second].map(is),
        ...calls(first, 'a1', 'WebFetch', { url: 'https://dates.example.test' }, 'ok'),
        says(first, 'It has time zones, in 11 kB.'),
        ended(first, 71 * SECOND, { result: 'It has time zones, in 11 kB.' }),
        says(second, 'It has everything, in 74 kB.'),
        ended(second, 96 * SECOND, { result: 'It has everything, in 74 kB.' }),
        ...[build, watch].map(is),
        prints(build, 'dist/index.js  11.2 kB\n✓ built in 8.1s\n'),
        ended(build, 9 * SECOND, { exitCode: 0 }),
        ended(watch, 40 * SECOND, { status: 'cancelled', ending: 'stopped_by_user' }),
      ];
    },
  },
};

export interface ActivityScene {
  session: Session;
  events: StoredSessionEvent[];
  activeTurn: { id: string; status: 'running' | 'awaiting_approval'; waiting: boolean } | null;
}

export function activityScenes(now: number): ActivityScene[] {
  const at = timestamps(now);
  return (Object.keys(SCENES) as Name[]).map((name, index) => {
    const { title, asks, events, answered, waiting = false, asking = false, over = false } = SCENES[name];
    const message = (seq: number, role: 'user' | 'assistant', body: string) => ({
      ...{ id: id('005', 9_000 + index * 10 + seq), seq, role, body, turnId: TURN_ID },
      createdAt: at(-23 * MINUTE),
    });
    const all: StoredSessionEvent[] = [
      { v: 1, type: 'message.created', message: message(1, 'user', asks) },
      ...events(now),
    ];
    if (answered !== undefined) {
      all.push({ ...turn, type: 'message.completed', message: message(2, 'assistant', answered) });
    }
    if (waiting) all.push({ ...turn, type: 'agent.state', state: 'waiting' });
    if (over) all.push({ ...turn, type: 'turn.completed', denied: [] });
    return {
      session: {
        ...{ id: ACTIVITY_SESSION_IDS[name], projectId: PROJECT_ID, ownerUserId: USER_ID, title },
        ...{ harness: 'fake', status: 'open', effective: LIMITS },
        provider: { id: id('010', 3), kind: 'local', name: 'Local' },
        machine: machine(now, { working: !over }),
        ...{ lastActivityAt: at(-MINUTE), createdAt: at(-23 * MINUTE) },
      },
      events: all,
      activeTurn: over ? null : { id: TURN_ID, status: asking ? 'awaiting_approval' : 'running', waiting },
    };
  });
}

/** What the server would say about everything that ran in a session. */
export const activitiesOf = (events: readonly { event: StoredSessionEvent }[]): Activity[] => [
  ...new Map(
    events.flatMap(({ event }) =>
      event.type === 'activity.updated' ? [[event.activity.id, event.activity] as const] : [],
    ),
  ).values(),
];

const MACHINE_FACTS: Record<string, { cpuPercent: number; memory: number; ports: number[] }> = {
  a: { cpuPercent: 2, memory: 184, ports: [5173] },
  b: { cpuPercent: 161, memory: 912, ports: [] },
};

/** What the machine of a session with commands says, with something that an earlier turn left. */
export function processesOf(
  sessionId: string,
  activities: readonly Activity[],
  now: number,
): BackgroundProcess[] {
  if (sessionId !== ACTIVITY_SESSION_IDS.command) return [];
  const process = (
    key: string,
    command: string,
    { cpuPercent, memory, ports }: { cpuPercent: number; memory: number; ports: number[] },
  ) => ({
    ...{ id: `${String(key.charCodeAt(0) + 400)}-90210`, command, cwd: '/workspace/web', cpuPercent, ports },
    memoryBytes: memory * 1024 * 1024,
  });
  return [
    ...activities
      .filter(({ status }) => status === 'running')
      .map(({ id: key, title, turnId, startedAt }) => ({
        ...process(key, title, MACHINE_FACTS[key] ?? { cpuPercent: 0, memory: 12, ports: [] }),
        ...{ startedAt, activity: { turnId, id: key } },
      })),
    {
      ...process('z', 'python3 -m http.server 8080', { cpuPercent: 0, memory: 19, ports: [8080] }),
      ...{ startedAt: timestamps(now)(-52 * MINUTE), activity: null },
    },
  ];
}

/** The machine has more of an output than the conversation. */
export function outputOf(
  events: readonly { event: StoredSessionEvent }[],
  activityId: string,
): ActivityOutput {
  const tail =
    events
      .map(({ event }) => event)
      .findLast(
        (event): event is Extract<StoredSessionEvent, { type: 'activity.output' }> =>
          event.type === 'activity.output' && event.activityId === activityId,
      )?.tail ?? '';
  const earlier = tail === TEST_OUTPUT ? EARLIER_OUTPUT : '';
  const text = earlier + tail;
  return { text, bytes: text.length };
}

const EARLIER_OUTPUT = Array.from(
  { length: 40 },
  (_, index) =>
    ` ✓ src/billing/case-${String(index + 1)}.test.ts (${String((index % 7) + 2)} tests) ${String(20 + index * 3)}ms\n`,
).join('');
