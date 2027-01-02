import {
  type Activity,
  type Approval,
  type Attachment,
  foldEvents,
  type MachineView,
  type MachineServer,
  type Message,
  type PullRequest,
  SessionEvent,
  type SessionEvent as Event,
  type SessionRepository,
  type SessionSnapshot,
  StoredSessionEvent,
} from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { machine, sessions, TURN_COST } from '../../demo/demo-data.ts';
import { activityOf, snapshotOf, stored } from '../../testing/snapshot.ts';
import { parseSessionEvent } from './parse-event.ts';
import {
  activeTurn,
  type AssistantPart,
  EMPTY_TIMELINE,
  pendingApprovals,
  type Timeline,
  type TimelineAction,
  timelineReducer,
} from './timeline.ts';

const [exampleSession] = sessions(0);
if (!exampleSession) throw new Error('no example session');
const session = { ...exampleSession, machine: machine(0) };
const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const TURN = uuid(1);
const OTHER_TURN = uuid(2);

const message = (
  seq: number,
  role: Message['role'],
  body: string,
  turnId: string | null = TURN,
): Message => ({
  id: uuid(100 + seq),
  seq,
  role,
  body,
  turnId,
  createdAt: '2026-12-29T12:00:00Z',
});
const approval = (change: Partial<Approval> = {}): Approval => ({
  id: uuid(50),
  turnId: TURN,
  source: 'gateway',
  callId: 'a',
  connector: 'github',
  tool: 'create_issue',
  arguments: { title: 'A' },
  status: 'pending',
  expiresAt: '2026-12-29T12:10:00Z',
  answeredAt: null,
  ...change,
});
/** A snapshot with messages as the only events, or with any part replaced. */
const snapshot = ({ messages = [], ...change }: Partial<SessionSnapshot> = {}): SessionSnapshot =>
  snapshotOf(
    messages.map((message) =>
      message.role === 'user'
        ? { v: 1, type: 'message.created', message }
        : { v: 1, type: 'message.completed', turnId: message.turnId ?? TURN, message },
    ),
    { session, ...change },
  );
const requested = (callId: string, args: unknown = { title: 'A' }): StoredSessionEvent => ({
  v: 1,
  type: 'tool.requested',
  turnId: TURN,
  callId,
  connector: 'github',
  tool: 'create_issue',
  arguments: args,
});
const delta = (text: string, turnId = TURN): StoredSessionEvent => ({
  v: 1,
  type: 'message.delta',
  turnId,
  text,
});
const status = (change: Partial<MachineView>): StoredSessionEvent => ({
  v: 1,
  type: 'machine.status',
  machine: machine(0, change),
});

const portOpened: StoredSessionEvent = {
  v: 1,
  type: 'ports.changed',
  listening: [{ port: 5173, process: 'node' }],
  opened: [{ port: 5173, process: 'node' }],
};
const browserAsked: Extract<StoredSessionEvent, { type: 'browser.changed' }> = {
  v: 1,
  type: 'browser.changed',
  browser: { held: false, asked: { id: uuid(7), text: 'Sign in', at: '2026-12-29T12:00:00Z' }, opened: null },
  news: 'asked',
};
const modelChanged: StoredSessionEvent = {
  v: 1,
  type: 'session.model_changed',
  ...{ model: 'sonnet', reasoningEffort: 'high' },
  previous: { model: null, reasoningEffort: null },
  reason: 'user',
};

const repository: SessionRepository = {
  host: 'github',
  fullName: 'acme/web',
  url: 'https://github.com/acme/web',
  accountId: null,
  requestedRef: null,
  branch: 'main',
  commit: null,
  status: 'ready',
  problem: null,
};
const repositoryStatus = (
  change: 'cloning' | 'cloned' | 'moved',
  { turnId = TURN, replaced = false, branch = 'main' } = {},
): StoredSessionEvent => ({
  v: 1,
  type: 'repository.status',
  turnId,
  change,
  replaced,
  repository: { ...repository, branch },
});

const pullRequest: PullRequest = {
  ...{ number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Fix', draft: true },
  ...{ checks: null, head: 'work', base: 'main', refreshedAt: new Date(0).toISOString() },
  state: 'open',
};
const withPullRequest = { ...repository, branch: 'work', pullRequest };
const counts = { files: 1, additions: 1, deletions: 0, uncommitted: 1, ahead: 0, behind: 0, unpushed: 0 };
const commit = { commit: 'c'.repeat(40), subject: 'Fix it' };
const at = { ...repository, branch: 'work' };
/** What happens between a change and a pull request. */
const WORK: StoredSessionEvent[] = [
  { v: 1, type: 'repository.changes', turnId: TURN, counts },
  { v: 1, type: 'repository.committed', commit, repository: at },
  { v: 1, type: 'repository.pushed', branch: 'work', commits: 1, repository: at },
  { v: 1, type: 'repository.pull_request', before: null, repository: withPullRequest },
];

const added = { ...repository, id: uuid(70), fullName: 'acme/api', status: 'pending' } as const;
const addedStatus = (change: 'cloning' | 'failed' | 'cloned'): StoredSessionEvent => ({
  ...{ v: 1, type: 'repository.status', turnId: null, change, replaced: false },
  repository: { ...added, status: change === 'cloned' ? 'ready' : change },
});
const progressed = (phase: 'history' | 'files', percent: number | null): StoredSessionEvent => ({
  ...{ v: 1, type: 'repository.progress', turnId: null, repositoryId: added.id, phase, percent },
});
/** Another repository comes and goes between turns. */
const ANOTHER: StoredSessionEvent[] = [
  { v: 1, type: 'repository.added', repository: added },
  addedStatus('cloning'),
  progressed('history', 40),
  progressed('files', null),
  addedStatus('cloned'),
  { v: 1, type: 'repository.removed', repository: { ...added, status: 'ready' }, deleteFiles: false },
];
const artifactSaved: StoredSessionEvent = {
  ...{ v: 1, type: 'artifact.saved', turnId: TURN },
  artifact: {
    ...{ id: uuid(70), title: 'Report', path: 'outputs/report.md', bytes: 12, sha256: 'a'.repeat(64) },
    ...{ fileKind: 'markdown', mediaType: 'text/markdown' },
    ...{ createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() },
  },
};

const modeChanged: StoredSessionEvent = {
  ...{ v: 1, type: 'session.mode_changed', permissionMode: 'plan', previous: null, reason: 'user' },
};

const cleared: StoredSessionEvent = { v: 1, type: 'session.cleared', throughSeq: 2 };
const resource = { kind: 'connection' as const, id: uuid(62), name: 'Staging' };
const unavailable: StoredSessionEvent = {
  ...{ v: 1, type: 'resource.changed', turnId: uuid(3), resource },
  problem: { code: 'sign_in_required', reason: 'its AWS sign-in has expired' },
};
const moved: StoredSessionEvent = {
  ...{ v: 1, type: 'session.moved' },
  from: { id: uuid(60), kind: 'daytona', name: 'team-eu' },
  to: { id: uuid(61), kind: 'aws-ec2', name: 'ireland' },
};

const reduce = (timeline: Timeline, ...actions: TimelineAction[]) =>
  actions.reduce(timelineReducer, timeline);
/** Events in the order given, numbered after the ones already seen. */
const receive = (timeline: Timeline, ...events: Event[]) =>
  events.reduce((current, event) => {
    const covered = event.type === 'snapshot' ? (event.timeline.at(-1)?.seq ?? 0) : 0;
    const seq = Math.max(current.lastSeq + 1, covered);
    return timelineReducer(current, { type: 'event', seq, event });
  }, timeline);
const start = (...events: Event[]) => receive(EMPTY_TIMELINE, snapshot(), ...events);

/** The timeline in a form that is easy to compare. */
const outline = (timeline: Timeline) =>
  timeline.items.map((item) => {
    if (item.kind === 'user') return `user: ${item.body} [${item.delivery}]`;
    if (item.kind === 'notice') {
      const { notice } = item;
      return notice.type === 'machine' ? `machine: ${notice.phase} ${notice.machine.status}` : notice.type;
    }
    return item.parts.map(outlinePart);
  });
const outlinePart = (part: AssistantPart): string => {
  switch (part.type) {
    case 'text':
      return `${part.text}${part.streaming ? '|' : ''}`;
    case 'tool':
      return `${part.tool} ${part.status} ${part.approval?.status ?? '-'}`;
    case 'approval':
      return `approval ${part.approval.status}`;
    case 'denied':
      return `denied ${part.reason}`;
    case 'skill':
      return `skill ${part.skill}`;
    case 'command':
      return `command ${part.command}`;
    case 'hook':
      return `hook ${part.run.event}`;
    case 'compacted':
      return `compacted ${part.compaction.trigger}`;
    case 'question':
      return `question ${part.questions.map(({ question }) => question).join()}`;
    case 'activity':
      return `${part.activity.id} ${part.activity.status} (${part.parts.map(outlinePart).join(', ')})`;
  }
};
const inTurn = (event: StoredSessionEvent, turnId: string) =>
  ({
    ...event,
    turnId,
    ...(event.type === 'activity.updated' && { activity: { ...event.activity, turnId } }),
  }) as StoredSessionEvent;
/** An agent or a command as it is from now on. */
const activity = (id: string, change: Partial<Activity> = {}): StoredSessionEvent => ({
  ...{ v: 1, type: 'activity.updated', turnId: TURN },
  activity: activityOf({ turnId: TURN, id, ...change }),
});
const ended = { status: 'completed', ending: 'finished', endedAt: '2026-12-29T12:01:00Z' } as const;
const inside = (activityId: string, event: StoredSessionEvent) =>
  ({ ...event, activityId }) as StoredSessionEvent;
const says = (activityId: string, text: string): StoredSessionEvent => ({
  ...{ v: 1, type: 'activity.message', turnId: TURN },
  ...{ activityId, text },
});
const gotOn = (activityId: string, tokens: number): StoredSessionEvent => ({
  ...{ v: 1, type: 'activity.progress', turnId: TURN },
  ...{ activityId, tokens, model: 'small', at: '2027-01-01T12:00:00.000Z' },
});
const prints = (activityId: string, tail: string): StoredSessionEvent => ({
  ...{ v: 1, type: 'activity.output', turnId: TURN },
  ...{ activityId, tail },
});
const asks: StoredSessionEvent = {
  ...{ v: 1, type: 'question.asked', turnId: TURN, callId: 'q' },
  questions: [{ id: '1', header: null, question: 'Which one?', options: [], multiple: false }],
};
const agentIs = (state: 'working' | 'waiting'): StoredSessionEvent => ({
  ...{ v: 1, type: 'agent.state', turnId: TURN, state },
});

const budgetWarning: Event = {
  ...{ v: 1, type: 'budget.warning', turnId: TURN, scope: 'project', level: 'warning', percent: 83 },
  resetsAt: '2031-01-01T00:00:00.000Z',
};

const offeredServer: MachineServer = {
  ...{ name: 'docs', origin: 'repository', transport: 'stdio', target: 'npx docs', digest: 'a'.repeat(64) },
  ...{ state: 'offered', problem: null, tools: null },
};

it('has a rule for every event type of the contract', () => {
  const seen = new Set<string>();
  const examples: Event[] = [
    snapshot(),
    { v: 1, type: 'message.created', message: message(1, 'user', 'Hi') },
    { v: 1, type: 'turn.started', turnId: TURN },
    { v: 1, type: 'turn.model', turnId: TURN, reportedModel: 'claude-opus-5-6' },
    delta('Hel'),
    { v: 1, type: 'message.completed', turnId: TURN, message: message(2, 'assistant', 'Hello') },
    requested('a'),
    { v: 1, type: 'approval.required', turnId: TURN, approval: approval() },
    { v: 1, type: 'approval.resolved', turnId: TURN, approval: approval({ status: 'allowed' }) },
    { v: 1, type: 'tool.completed', turnId: TURN, callId: 'a', ok: true, text: 'done' },
    { v: 1, type: 'turn.limits', turnId: TURN, limits: { plan: null, windows: [] } },
    { v: 1, type: 'turn.usage', turnId: TURN, modelUsage: [] },
    activity('x'),
    says('x', 'Looking'),
    prints('x', 'line 1'),
    gotOn('x', 10),
    agentIs('waiting'),
    asks,
    { v: 1, type: 'turn.hurried', turnId: TURN },
    { v: 1, type: 'turn.joined', turnId: uuid(4), into: TURN },
    budgetWarning,
    { v: 1, type: 'turn.completed', turnId: TURN, denied: [], cost: TURN_COST },
    { v: 1, type: 'turn.failed', turnId: OTHER_TURN, error: 'broken' },
    { v: 1, type: 'turn.interrupted', turnId: uuid(3), reason: 'machine_expired' },
    status({ status: 'paused' }),
    { v: 1, type: 'connector.denied', turnId: null, connector: 'github', tool: null, reason: 'not allowed' },
    { v: 1, type: 'skill.used', turnId: TURN, skill: 'review-diff', callId: 'a' },
    { v: 1, type: 'command.used', turnId: TURN, command: 'demo:hello' },
    {
      ...{ v: 1, type: 'hook.ran', turnId: TURN, plugin: 'demo', event: 'Stop' },
      ...{ ok: false, exitCode: 1, durationMs: 5, output: 'no' },
    },
    {
      ...{ v: 1, type: 'conversation.compacted', turnId: TURN, trigger: 'auto' },
      ...{ summary: 'The plan so far', tokensBefore: 180_000, tokensAfter: 6_000 },
    },
    modelChanged,
    modeChanged,
    moved,
    cleared,
    unavailable,
    { v: 1, type: 'servers.changed', turnId: TURN, servers: [], news: [] },
    repositoryStatus('cloning'),
    ...WORK,
    ...ANOTHER,
    artifactSaved,
    portOpened,
    browserAsked,
    { v: 1, type: 'session.updated', session: { ...session, title: 'Renamed' } },
  ];
  let timeline = EMPTY_TIMELINE;
  for (const event of examples) {
    seen.add(event.type);
    const next = receive(timeline, SessionEvent.parse(event));
    const unchanged = { ...timeline, events: next.events, lastSeq: next.lastSeq };
    // The turn's last event has the sum, so only the server needs this one.
    if (event.type === 'turn.usage') expect(next).toEqual(unchanged);
    else expect(next, event.type).not.toEqual(unchanged);
    timeline = next;
  }
  expect([...seen].sort()).toEqual(SessionEvent.options.map((option) => option.shape.type.value).sort());
  expect(timeline.session?.title).toBe('Renamed');
  expect(activeTurn(timeline)).toBeNull();
});

it('keeps with a turn what it was started with, and says when the model changes', () => {
  const chosen = { model: 'sonnet', reasoningEffort: null };
  const timeline = start(
    { v: 1, type: 'turn.started', turnId: TURN, ...chosen },
    { v: 1, type: 'turn.model', turnId: TURN, reportedModel: 'claude-sonnet-5-6' },
    delta('Hi'),
    { v: 1, type: 'turn.completed', turnId: TURN, denied: [] },
    modelChanged,
    modeChanged,
  );
  expect(timeline.turns).toEqual([
    { id: TURN, status: 'completed', ...chosen, reportedModel: 'claude-sonnet-5-6' },
  ]);
  expect(outline(timeline)).toEqual([['Hi'], 'model_changed', 'mode_changed']);
});

it('keeps what a turn used, and notices what says something about the plan', () => {
  const limit = { window: 'five_hour', minutes: 300, resetsAt: '2026-12-29T17:00:00Z' };
  const timeline = start(
    { v: 1, type: 'turn.limits', turnId: TURN, limits: { plan: 'plus', windows: [] } },
    { v: 1, type: 'turn.completed', turnId: TURN, denied: [], cost: TURN_COST },
  );
  expect(timeline.turns).toEqual([{ id: TURN, status: 'completed', cost: TURN_COST }]);
  const { limitsSeq } = timeline;
  expect(limitsSeq).toBeGreaterThan(0);
  const failed = receive(timeline, { v: 1, type: 'turn.failed', turnId: OTHER_TURN, error: 'no', limit });
  expect(failed.limitsSeq).toBeGreaterThan(limitsSeq);
  expect(failed.items.at(-1)).toMatchObject({ notice: { type: 'turn_failed', limit } });
});

it('says once per clone how far it is, and follows the branch without a word', () => {
  const last = (timeline: Timeline) => {
    const item = timeline.items.at(-1);
    return item?.kind === 'notice' && item.notice.type === 'repository' ? item.notice.state : null;
  };
  const cloning = start(repositoryStatus('cloning'));
  expect(last(cloning)).toBe('cloning');
  const cloned = receive(cloning, repositoryStatus('cloned'));
  expect(outline(cloned)).toEqual(['repository']);
  expect(last(cloned)).toBe('cloned');
  const moved = receive(cloned, repositoryStatus('moved', { branch: 'feature' }));
  expect(outline(moved)).toEqual(['repository']);
  expect(moved.session?.repository?.branch).toBe('feature');
  // Another machine clones again, and a clone that was stopped does not go on forever.
  const again = receive(moved, repositoryStatus('cloning', { turnId: OTHER_TURN, replaced: true }), {
    v: 1,
    type: 'turn.interrupted',
    turnId: OTHER_TURN,
    reason: 'user',
  });
  expect(outline(again)).toEqual(['repository', 'repository', 'turn_interrupted']);
  expect(again.items[1]).toMatchObject({ notice: { state: 'stopped', replaced: true } });
});

it('keeps several repositories apart', () => {
  const api = { ...repository, id: OTHER_TURN, fullName: 'acme/api' };
  const ofApi = { ...repositoryStatus('cloning'), repository: api } as StoredSessionEvent;
  const both = receive(start(repositoryStatus('cloning')), ofApi, repositoryStatus('cloned'));
  expect(both.items).toMatchObject([
    { notice: { state: 'cloned', repository: { fullName: 'acme/web' } } },
    { notice: { state: 'cloning', repository: { fullName: 'acme/api' } } },
  ]);
  const pushed: StoredSessionEvent = {
    ...{ v: 1, type: 'repository.pushed', branch: 'work', commits: 1 },
    repository: { ...api, branch: 'work' },
  };
  const { session } = receive(both, pushed);
  expect(session?.repositories?.map(({ fullName, branch }) => [fullName, branch])).toEqual([
    ['acme/web', 'main'],
    ['acme/api', 'work'],
  ]);
  expect(session?.repository?.fullName).toBe('acme/web');
});

it('shows the events of a snapshot and continues with later ones', () => {
  const timeline = receive(
    EMPTY_TIMELINE,
    snapshot({
      messages: [message(1, 'user', 'Hi'), message(2, 'assistant', 'Hello')],
      activeTurn: { id: TURN, status: 'running' },
    }),
    delta('More'),
  );
  expect(outline(timeline)).toEqual(['user: Hi [sent]', ['Hello', 'More|']]);
  expect(activeTurn(timeline)).toEqual({ id: TURN, status: 'running' });
});

it('ignores repeated events', () => {
  const timeline = start(delta('a'));
  expect(reduce(timeline, { type: 'event', seq: timeline.lastSeq, event: delta('a') })).toBe(timeline);
  expect(reduce(timeline, { type: 'event', seq: 1, event: snapshot() })).toBe(timeline);
});

it('collects deltas, then replaces them with the completed message, once', () => {
  const streaming = start(delta('Hel'), delta('lo wrld'));
  expect(outline(streaming)).toEqual([['Hello wrld|']]);
  const completed: Event = {
    v: 1,
    type: 'message.completed',
    turnId: TURN,
    message: message(1, 'assistant', 'Hello world'),
  };
  expect(outline(receive(streaming, completed))).toEqual([['Hello world']]);
  expect(outline(receive(streaming, completed, completed, delta('Next')))).toEqual([
    ['Hello world', 'Next|'],
  ]);
});

it('keeps what the agent says before a tool call and before its answer, in order', () => {
  // As the API relays a turn with interim messages: only the last one becomes a stored message.
  const timeline = start(
    delta('First.'),
    delta('\n\n'),
    requested('a'),
    { v: 1, type: 'tool.completed', turnId: TURN, callId: 'a', ok: true, text: 'done' },
    delta('It ran.'),
    delta('\n\n'),
    delta('All good.'),
    { v: 1, type: 'message.completed', turnId: TURN, message: message(2, 'assistant', 'All good.') },
  );
  expect(outline(timeline)).toEqual([['First.\n\n', 'create_issue ok -', 'It ran.\n\nAll good.']]);
});

it('does not mix the text of two turns', () => {
  expect(outline(start(delta('one'), delta('two', OTHER_TURN), delta(' more')))).toEqual([
    ['one more|'],
    ['two|'],
  ]);
});

describe('tools and approvals', () => {
  it('follows a call through its approval', () => {
    let timeline = start(requested('a', { title: 'other' }), requested('b'), {
      v: 1,
      type: 'approval.required',
      turnId: TURN,
      approval: approval({ callId: 'b' }),
    });
    expect(outline(timeline)).toEqual([['create_issue running -', 'create_issue running pending']]);
    expect(activeTurn(timeline)?.status).toBe('awaiting_approval');
    expect(pendingApprovals(timeline)).toHaveLength(1);

    timeline = receive(
      timeline,
      {
        v: 1,
        type: 'approval.resolved',
        turnId: TURN,
        approval: approval({ callId: 'b', status: 'allowed' }),
      },
      { v: 1, type: 'tool.completed', turnId: TURN, callId: 'b', ok: true, text: 'done' },
      { v: 1, type: 'tool.completed', turnId: TURN, callId: 'a', ok: false, error: 'no' },
    );
    expect(outline(timeline)).toEqual([['create_issue failed -', 'create_issue ok allowed']]);
    expect(activeTurn(timeline)?.status).toBe('running');
  });

  it('matches the call of the same turn, whatever else looks alike', () => {
    const inTurn = (turnId: string, event: StoredSessionEvent) =>
      ({ ...event, turnId }) as StoredSessionEvent;
    // Harnesses count their calls per turn.
    const timeline = start(requested('a'), inTurn(OTHER_TURN, requested('a')), {
      v: 1,
      type: 'approval.required',
      turnId: OTHER_TURN,
      approval: approval({ turnId: OTHER_TURN }),
    });
    expect(outline(timeline)).toEqual([['create_issue running -'], ['create_issue running pending']]);
  });

  it('shows an open question whose call is in earlier events, until those are loaded', () => {
    const waiting = receive(
      EMPTY_TIMELINE,
      snapshotOf([], {
        session,
        timeline: stored([delta('One moment')], 10),
        hasMore: true,
        pendingApprovals: [approval()],
        activeTurn: { id: TURN, status: 'awaiting_approval' },
      }),
    );
    expect(outline(waiting)).toEqual([['One moment', 'approval pending']]);
    expect(activeTurn(waiting)).toEqual({ id: TURN, status: 'awaiting_approval' });
    const complete = reduce(waiting, {
      type: 'earlier',
      before: 10,
      hasMore: false,
      events: stored(
        [requested('a'), { v: 1, type: 'approval.required', turnId: TURN, approval: approval() }],
        8,
      ),
    });
    expect(outline(complete)).toEqual([['create_issue running pending', 'One moment|']]);
    expect(activeTurn(complete)?.status).toBe('awaiting_approval');
  });

  it('leaves nothing unfinished when the turn ends', () => {
    const timeline = start(
      requested('a'),
      { v: 1, type: 'approval.required', turnId: TURN, approval: approval() },
      delta('par'),
      { v: 1, type: 'turn.interrupted', turnId: TURN },
    );
    expect(outline(timeline)).toEqual([['create_issue stopped expired', 'par'], 'turn_interrupted']);
    expect(activeTurn(timeline)).toBeNull();
  });
});

describe('machine', () => {
  it('shares one notice between the steps of a phase', () => {
    const timeline = start(
      status({ status: 'pausing' }),
      status({ status: 'paused' }),
      status({ status: 'resuming' }),
      status({ status: 'running' }),
      status({ status: 'running', working: true }),
      status({ status: 'destroying' }),
      status({ status: 'destroyed' }),
    );
    expect(outline(timeline)).toEqual([
      'machine: pause paused',
      'machine: resume running',
      'machine: end destroyed',
    ]);
    expect(timeline.session?.machine?.status).toBe('destroyed');
  });

  it('draws a divider when the conversation continues on another machine, and only then', () => {
    const first = receive(
      EMPTY_TIMELINE,
      snapshot({ session: { ...session, machine: null } }),
      status({ status: 'requested' }),
      status({ status: 'running' }),
    );
    expect(outline(first)).toEqual(['machine: start running']);
    const replaced = receive(
      first,
      status({ status: 'destroyed' }),
      status({ status: 'provisioning', generation: 2 }),
      status({ status: 'running', generation: 2 }),
      // Late news about the machine before.
      status({ status: 'destroyed', generation: 1 }),
    );
    expect(outline(replaced)).toEqual([
      'machine: start running',
      'machine: end destroyed',
      'new_machine',
      'machine: start running',
    ]);
    expect(replaced.session?.machine?.generation).toBe(2);
  });

  it('knows a pause and a replacement from the events of a snapshot', () => {
    const later = snapshotOf(
      [
        status({ status: 'paused' }),
        status({ status: 'destroyed', failure: 'machine_lost' }),
        status({ status: 'requested', generation: 2 }),
      ],
      { session },
    );
    expect(outline(receive(EMPTY_TIMELINE, later))).toEqual([
      'machine: pause paused',
      'machine: end destroyed',
      'new_machine',
      'machine: start requested',
    ]);
  });

  it('puts what came instead in the place of a step that never got to its end', () => {
    const steps: [MachineView['status'], Partial<MachineView>, string][] = [
      ['booting', { status: 'failed', failure: 'provision_failed' }, 'end failed'],
      ['booting', { status: 'destroying', failure: 'boot_timeout' }, 'end destroying'],
      ['resuming', { status: 'destroyed', failure: 'machine_lost' }, 'end destroyed'],
      ['pausing', { status: 'running' }, 'resume running'],
      ['pausing', { status: 'destroying', failure: 'pause_failed' }, 'end destroying'],
    ];
    for (const [step, instead, expected] of steps) {
      expect(outline(start(status({ status: step }), status(instead)))).toEqual([`machine: ${expected}`]);
    }
  });

  it('stops every clone when the machine is replaced, also without a word about its end', () => {
    const running = [1, 2].map((generation) => status({ status: 'running', generation }));
    const timeline = start(...running.slice(0, 1), repositoryStatus('cloning'), ...running.slice(1));
    expect(timeline.items[0]).toMatchObject({ notice: { type: 'repository', state: 'stopped' } });
  });

  it('does not take the first machine of a window for a replacement', () => {
    const window = snapshotOf([status({ status: 'paused', generation: 2 })], { session, hasMore: true });
    expect(outline(receive(EMPTY_TIMELINE, window))).toEqual(['machine: pause paused']);
  });
});

describe('images of own messages', () => {
  const image = (id: number, name: string): Attachment => ({
    ...{ id: uuid(id), name, mediaType: 'image/png', bytes: 3, width: 1, height: 1 },
  });
  const send = (key: string, name: string): TimelineAction => ({
    ...{ type: 'send', key, message: { body: '', attachments: [image(1, name)] } },
  });
  const arrived = (attachments: Attachment[]): Event => ({
    ...{ v: 1, type: 'message.created', message: { ...message(1, 'user', ''), attachments } },
  });
  const shown = ({ items }: Timeline) =>
    items.map((item) => item.kind === 'user' && [item.key, item.delivery, item.attachments]);

  it('tell messages without a text apart, and become the ones the server has', () => {
    const both = reduce(start(), send('a', 'a.png'), send('b', 'b.png'));
    // A copy, as for a message that is sent again.
    const copy = [image(9, 'b.png')];
    const expected = [
      ['a', 'sending', [image(1, 'a.png')]],
      ['b', 'sent', copy],
    ];
    expect(shown(receive(both, arrived(copy)))).toEqual(expected);
    const reloaded = receive(both, snapshotOf([arrived(copy) as StoredSessionEvent], { session }));
    expect(new Set(shown(reloaded))).toEqual(new Set(expected));
  });
});

describe('own messages', () => {
  const sent = () => reduce(start(), { type: 'send', key: 'key', message: { body: 'Hi', attachments: [] } });
  const accepted: TimelineAction = { type: 'accepted', key: 'key', messageId: uuid(101), turnId: TURN };
  const created: Event = { v: 1, type: 'message.created', message: message(1, 'user', 'Hi') };

  it('appear at once and stay one message, whichever answer comes first', () => {
    expect(outline(sent())).toEqual(['user: Hi [sending]']);
    const responseFirst = receive(reduce(sent(), accepted), created);
    const eventFirst = reduce(receive(sent(), created), accepted);
    for (const timeline of [responseFirst, eventFirst]) {
      expect(outline(timeline)).toEqual(['user: Hi [sent]']);
      // The key stays, so the message is not mounted again.
      expect(timeline.items[0]?.key).toBe('key');
      expect(activeTurn(timeline)).toEqual({ id: TURN, status: 'queued' });
    }
  });

  it('do not reopen a turn that ended before the answer to the request came', () => {
    const ended = receive(sent(), created, { v: 1, type: 'turn.completed', turnId: TURN, denied: [] });
    expect(activeTurn(reduce(ended, accepted))).toBeNull();
  });

  it('can fail, be tried again or be discarded', () => {
    const failed = reduce(sent(), { type: 'send_failed', key: 'key', error: 'offline' });
    expect(outline(failed)).toEqual(['user: Hi [failed]']);
    expect(outline(reduce(failed, { type: 'resend', key: 'key' }))).toEqual(['user: Hi [sending]']);
    expect(outline(reduce(failed, { type: 'discard', key: 'key' }))).toEqual([]);
    // The request had arrived after all and only the answer was lost.
    expect(outline(receive(failed, created))).toEqual(['user: Hi [sent]']);
  });

  it('stay below what the server has already placed', () => {
    expect(outline(receive(sent(), delta('Still answering')))).toEqual([
      ['Still answering|'],
      'user: Hi [sending]',
    ]);
  });
});

describe('live and after a reload', () => {
  const answered = (status: Approval['status'], callId: string, id: number, turnId = TURN) =>
    approval({ status, callId, id: uuid(id), turnId });
  const user = (seq: number, body: string, turnId: string): StoredSessionEvent => ({
    v: 1,
    type: 'message.created',
    message: message(seq, 'user', body, turnId),
  });
  const said = (seq: number, body: string, turnId = TURN): StoredSessionEvent => ({
    v: 1,
    type: 'message.completed',
    turnId,
    message: message(seq, 'assistant', body, turnId),
  });
  /** One session with an event of every type and the orders in which the API and worker write them. */
  const RECORDED: StoredSessionEvent[] = [
    user(1, 'Hi', TURN),
    status({ status: 'requested' }),
    status({ status: 'booting' }),
    status({ status: 'running' }),
    { v: 1, type: 'turn.started', turnId: TURN },
    repositoryStatus('cloning'),
    { v: 1, type: 'session.updated', session: { ...session, title: 'Named' } },
    repositoryStatus('cloned'),
    delta('\n'),
    delta('  First'),
    delta(' this.'),
    delta('\n\n'),
    requested('a'),
    { v: 1, type: 'approval.required', turnId: TURN, approval: answered('pending', 'a', 50) },
    { v: 1, type: 'approval.resolved', turnId: TURN, approval: answered('allowed', 'a', 50) },
    { v: 1, type: 'tool.completed', turnId: TURN, callId: 'a', ok: true, text: 'done' },
    { v: 1, type: 'connector.denied', turnId: TURN, connector: 'github', tool: 'push', reason: 'policy' },
    portOpened,
    // It went away again, which is no news.
    { v: 1, type: 'ports.changed', listening: [], opened: [] },
    browserAsked,
    { ...browserAsked, browser: { ...browserAsked.browser, held: true, asked: null }, news: null },
    { v: 1, type: 'skill.used', turnId: TURN, skill: 'review-diff', callId: 'a' },
    { v: 1, type: 'command.used', turnId: TURN, command: 'demo:hello' },
    {
      ...{ v: 1, type: 'hook.ran', turnId: TURN, plugin: 'demo', event: 'Stop' },
      ...{ ok: false, exitCode: 1, durationMs: 5, output: 'no' },
    },
    {
      ...{ v: 1, type: 'conversation.compacted', turnId: TURN, trigger: 'auto' },
      ...{ summary: 'The plan so far', tokensBefore: 180_000, tokensAfter: 6_000 },
    },
    delta('Then '),
    // Someone writes the next message while the answer streams.
    user(2, 'And then?', OTHER_TURN),
    status({ status: 'running', working: true }),
    delta('that.'),
    said(3, 'that.'),
    { v: 1, type: 'turn.limits', turnId: TURN, limits: { plan: 'plus', windows: [] } },
    { v: 1, type: 'turn.usage', turnId: TURN, modelUsage: [] },
    budgetWarning,
    repositoryStatus('moved', { branch: 'feature' }),
    { v: 1, type: 'turn.completed', turnId: TURN, denied: [], cost: TURN_COST },
    { v: 1, type: 'connector.denied', turnId: null, connector: 'github', tool: null, reason: 'policy' },
    ...WORK,
    ...ANOTHER,
    artifactSaved,
    modelChanged,
    modeChanged,
    { v: 1, type: 'turn.started', turnId: OTHER_TURN, model: 'sonnet', reasoningEffort: 'high' },
    { v: 1, type: 'turn.model', turnId: OTHER_TURN, reportedModel: 'claude-sonnet-5-6' },
    delta('Hel', OTHER_TURN),
    delta('lo', OTHER_TURN),
    said(4, 'Hello there', OTHER_TURN),
    ...[
      activity('x', { callId: 'x1' }),
      activity('y', { parentId: 'x', kind: 'background_command' }),
      says('x', 'Looking'),
      prints('y', 'one'),
      gotOn('x', 10),
      agentIs('waiting'),
      inside('x', requested('x2')),
      prints('y', 'one\ntwo'),
      asks,
      gotOn('x', 25),
      activity('y', { parentId: 'x', kind: 'background_command', ...ended }),
      activity('x', { callId: 'x1', ...ended, status: 'cancelled', ending: 'machine_ended' }),
    ].map((event) => inTurn(event, OTHER_TURN)),
    user(5, 'This as well', uuid(8)),
    { v: 1, type: 'turn.hurried', turnId: uuid(8) },
    { v: 1, type: 'turn.joined', turnId: uuid(8), into: OTHER_TURN },
    delta('More', OTHER_TURN),
    { v: 1, type: 'turn.failed', turnId: OTHER_TURN, error: 'machine_lost' },
    status({ status: 'destroying', failure: 'machine_lost' }),
    status({ status: 'destroyed', failure: 'machine_lost' }),
    moved,
    cleared,
    unavailable,
    { v: 1, type: 'servers.changed', turnId: TURN, servers: [offeredServer], news: ['docs'] },
    user(6, 'Once more', uuid(3)),
    status({ status: 'requested', generation: 2 }),
    status({ status: 'running', generation: 2 }),
    // Late news about the first machine.
    status({ status: 'destroyed' }),
    { v: 1, type: 'turn.started', turnId: uuid(3) },
    said(7, 'Nothing was streamed', uuid(3)),
    { ...(requested('a') as Extract<StoredSessionEvent, { type: 'tool.requested' }>), turnId: uuid(3) },
    {
      v: 1,
      type: 'approval.required',
      turnId: uuid(3),
      approval: answered('pending', 'a', 51, uuid(3)),
    },
    delta('par', uuid(3)),
    { v: 1, type: 'turn.interrupted', turnId: uuid(3) },
    status({ status: 'resuming', generation: 2 }),
    status({ status: 'destroying', generation: 2, failure: 'boot_timeout' }),
    status({ status: 'requested', generation: 3 }),
    status({ status: 'requested', generation: 4 }),
    status({ status: 'running', generation: 4 }),
    status({ status: 'paused', generation: 4 }),
    { v: 1, type: 'session.updated', session: { ...session, machine: null, status: 'archived' } },
  ];

  /** What the API would answer after `cut` events: folded, and at most `limit` of them. */
  const snapshotAt = (cut: number, limit = Infinity): SessionSnapshot => {
    const live = liveUntil(cut);
    const folded = foldEvents(stored(RECORDED.slice(0, cut)));
    return snapshotOf([], {
      session: live.session ?? session,
      timeline: folded.slice(-limit),
      hasMore: folded.length > limit,
      pendingApprovals: pendingApprovals(live),
      activeTurn: activeTurn(live),
      activities: [...live.activities],
    });
  };
  const apply = (timeline: Timeline, from: number, to = RECORDED.length) =>
    RECORDED.slice(from, to).reduce(
      (current, event, index) => timelineReducer(current, { type: 'event', seq: from + index + 1, event }),
      timeline,
    );
  const opened = (event: SessionSnapshot, seq: number, timeline = EMPTY_TIMELINE) =>
    timelineReducer(timeline, { type: 'event', seq, event });
  const liveUntil = (cut: number): Timeline => apply(opened(snapshotOf([], { session }), 0), 0, cut);
  const live = liveUntil(RECORDED.length);

  it('covers every stored event type', () => {
    expect(new Set(RECORDED.map(({ type }) => type)).size).toBe(StoredSessionEvent.options.length);
  });

  it('are the same at every point where the page can be opened', () => {
    for (let cut = 0; cut <= RECORDED.length; cut += 1) {
      const reloaded = opened(snapshotAt(cut), cut);
      expect(reloaded, `opened after ${String(cut)}`).toEqual(liveUntil(cut));
      expect(apply(reloaded, cut), `continued after ${String(cut)}`).toEqual(live);
    }
  });

  it('are the same after a new snapshot in the middle of a connection', () => {
    for (let seen = 0; seen <= RECORDED.length; seen += 5) {
      for (let cut = seen; cut <= RECORDED.length; cut += 3) {
        const again = opened(snapshotAt(cut), cut, liveUntil(seen));
        expect(apply(again, cut), `${String(seen)}, then ${String(cut)}`).toEqual(live);
      }
    }
  });

  it('are the same once everything earlier is loaded, page by page', () => {
    const all = foldEvents(stored(RECORDED));
    for (const limit of [1, 3, 7]) {
      for (let cut = 1; cut <= RECORDED.length; cut += 1) {
        // Some more arrives before the person asks for what was before.
        let timeline = apply(opened(snapshotAt(cut, limit), cut), cut, cut + 2);
        while (timeline.hasMore) {
          const before = timeline.events[0]?.seq ?? 0;
          const older = all.filter(({ seq }) => seq < before);
          timeline = reduce(timeline, {
            type: 'earlier',
            before,
            events: older.slice(-limit),
            hasMore: older.length > limit,
          });
        }
        expect(apply(timeline, cut + 2), `${String(limit)} from ${String(cut)}`).toEqual(live);
      }
    }
  });

  it('keeps earlier events that are loaded when a snapshot continues them, and drops them otherwise', () => {
    const cut = 20;
    const [full, window] = [liveUntil(cut), snapshotAt(cut + 4, 6)];
    expect(opened(window, cut + 4, full)).toEqual(liveUntil(cut + 4));
    const far = opened(snapshotAt(RECORDED.length, 3), RECORDED.length, full);
    expect(far).toMatchObject({ hasMore: true });
    expect(far.events).toHaveLength(3);
  });

  it('ignores earlier events that no longer fit', () => {
    expect(reduce(live, { type: 'earlier', before: 7, events: [], hasMore: true })).toBe(live);
  });

  it('keeps the messages sent from this page through a snapshot', () => {
    const send = (key: string, body: string): TimelineAction => ({
      ...{ type: 'send', key, message: { body, attachments: [] } },
    });
    const before = reduce(
      liveUntil(0),
      send('answered', 'Hi'),
      { type: 'accepted', key: 'answered', messageId: uuid(101), turnId: TURN },
      // Its answer got lost, but the message arrived.
      send('lost', 'And then?'),
      { type: 'send_failed', key: 'lost', error: 'offline' },
      send('new', 'Still going'),
    );
    // The message that was written while the answer streamed is the last one.
    const cut =
      RECORDED.findIndex((event) => event.type === 'message.created' && event.message.seq === 2) + 1;
    const after = opened(snapshotAt(cut), cut, before);
    const users = after.items.flatMap((item) => (item.kind === 'user' ? [[item.key, item.delivery]] : []));
    expect(users).toEqual([
      ['answered', 'sent'],
      ['lost', 'sent'],
      ['new', 'sending'],
    ]);
    expect(after.items.at(-1)?.key).toBe('new');
  });
});

describe('work in a repository', () => {
  const noticesOf = (...events: Event[]) => {
    const timeline = receive(EMPTY_TIMELINE, snapshotOf([], { session }), ...events);
    const notices = timeline.items.flatMap((item) => (item.kind === 'notice' ? [item.notice] : []));
    return { notices, repository: timeline.session?.repository };
  };

  it('says what was committed, pushed and opened, and keeps the session up to date', () => {
    const { notices, repository: now } = noticesOf(...WORK);
    expect(notices).toEqual([
      { type: 'committed', subject: 'Fix it', branch: 'work' },
      { type: 'pushed', branch: 'work', commits: 1 },
      { type: 'pull_request', before: null, pullRequest },
    ]);
    expect(now).toEqual(withPullRequest);
  });

  it('is silent about a pull request whose state is the same', () => {
    const checked = { ...withPullRequest, pullRequest: { ...pullRequest, checks: 'passing' as const } };
    const { notices, repository: now } = noticesOf({
      ...{ v: 1, type: 'repository.pull_request', before: 'open', repository: checked },
    });
    expect(notices).toEqual([]);
    expect(now?.pullRequest?.checks).toBe('passing');
  });
});

describe('parseSessionEvent', () => {
  const event = delta('a');
  const { type, ...bare } = event;

  it('reads the bare form of the API document and the envelope of the contract', () => {
    expect(parseSessionEvent({ type, data: JSON.stringify(bare), lastEventId: '7' })).toEqual({
      seq: 7,
      event,
    });
    const envelope = { seq: 8, at: '2026-12-29T12:00:00Z', event };
    expect(parseSessionEvent({ type, data: JSON.stringify(envelope), lastEventId: '8' })).toEqual({
      seq: 8,
      event,
    });
    expect(parseSessionEvent({ type, data: JSON.stringify(bare), lastEventId: '' })).toBeNull();
  });

  it('skips what it does not know in a snapshot and keeps the rest', () => {
    const { type, ...rest } = snapshotOf([event], { session });
    const strange = { seq: 2, at: '2026-12-29T12:00:00Z', event: { v: 1, type: 'message.sung' } };
    const data = JSON.stringify({ ...rest, timeline: [...rest.timeline, strange] });
    expect(parseSessionEvent({ type, data, lastEventId: '2' })).toEqual({ seq: 2, event: { type, ...rest } });
  });

  it.each([
    ['an unknown type', 'message.sung', '{"v":1}'],
    ['a later version', type, JSON.stringify({ ...bare, v: 2 })],
    ['text that is not JSON', type, 'oops'],
  ])('ignores %s', (_name, eventType, data) => {
    expect(parseSessionEvent({ type: eventType, data, lastEventId: '1' })).toBeNull();
  });
});

describe('a question of the gateway', () => {
  const call = (callId: string, title: string, tool = 'github__create_issue'): Event => ({
    v: 1,
    type: 'tool.requested',
    turnId: TURN,
    callId,
    connector: 'yoke',
    tool,
    arguments: { title },
  });
  const question = (id: number, title: string, tool = 'create_issue'): Event => ({
    v: 1,
    type: 'approval.required',
    turnId: TURN,
    approval: approval({ id: uuid(id), callId: `gateway-${String(id)}`, tool, arguments: { title } }),
  });

  it('belongs to the call with the same tool and arguments, whichever came first', () => {
    const pending = 'github__create_issue running pending';
    expect(outline(start(call('a', 'A'), question(50, 'A')))).toEqual([[pending]]);
    expect(outline(start(question(50, 'A'), call('a', 'A')))).toEqual([[pending]]);
    const both = start(call('a', 'A'), call('b', 'B'), question(51, 'B'));
    expect(outline(both)).toEqual([['github__create_issue running -', pending]]);
  });

  it('stands alone when no reported call fits, and never takes a finished one', () => {
    const done: Event = { v: 1, type: 'tool.completed', turnId: TURN, callId: 'a', ok: true };
    expect(outline(start(call('a', 'A'), done, question(50, 'A')))).toEqual([
      ['github__create_issue ok -', 'approval pending'],
    ]);
    expect(outline(start(call('a', 'A'), question(50, 'A', 'other')))).toEqual([
      ['github__create_issue running -', 'approval pending'],
    ]);
  });

  it('finds a call whose name had to be cut', () => {
    const cut = 'github__a_long_name_0123abcd';
    expect(outline(start(call('a', 'A', cut), question(50, 'A', 'a_long_name_that_goes_on')))).toEqual([
      [`${cut} running pending`],
    ]);
  });
});

describe('what runs next to the agent', () => {
  const work = [
    { v: 1, type: 'message.created', message: message(1, 'user', 'Go') },
    { v: 1, type: 'turn.started', turnId: TURN },
    delta('Two agents. '),
    requested('call-a'),
    requested('call-b'),
    activity('a', { callId: 'call-a' }),
    activity('b', { callId: 'call-b' }),
    { v: 1, type: 'tool.completed', turnId: TURN, callId: 'call-a', ok: true, text: 'started' },
    says('a', 'Looking'),
    inside('b', requested('inner')),
    activity('c', { parentId: 'b', kind: 'background_command' }),
    prints('c', 'line 1'),
    { v: 1, type: 'message.completed', turnId: TURN, message: message(2, 'assistant', 'They work.') },
    agentIs('waiting'),
    { v: 1, type: 'tool.completed', turnId: TURN, callId: 'inner', ok: true, text: 'yes' },
    prints('c', 'line 1\nline 2'),
    activity('b', { callId: 'call-b', ...ended, status: 'failed', result: 'No' }),
    agentIs('working'),
    delta('One failed.'),
    activity('c', { parentId: 'b', kind: 'background_command', ...ended }),
    activity('a', { callId: 'call-a', ...ended }),
    { v: 1, type: 'turn.completed', turnId: TURN, denied: [] },
  ] satisfies StoredSessionEvent[];

  it('has a place in the conversation, and what it does is inside', () => {
    expect(outline(start(...work))).toEqual([
      'user: Go [sent]',
      [
        'Two agents. ',
        'a completed (Looking)',
        'b failed (create_issue ok -, c completed ())',
        'They work.',
        'One failed.',
      ],
    ]);
  });

  it('is the same after a reload, wherever the page was opened', () => {
    const whole = start(...work);
    for (let count = 1; count <= work.length; count++) {
      const before = work.slice(0, count);
      const last = new Map(
        before.flatMap((event) =>
          event.type === 'activity.updated' ? [[event.activity.id, event.activity]] : [],
        ),
      );
      const opened = receive(
        EMPTY_TIMELINE,
        snapshot({ timeline: stored(before), activities: [...last.values()] }),
      );
      const seen = work
        .slice(count)
        .reduce(
          (timeline, event, index) => reduce(timeline, { type: 'event', seq: count + index + 1, event }),
          opened,
        );
      expect(outline(seen), `opened after ${String(count)}`).toEqual(outline(whole));
      expect(seen.activities).toHaveLength(3);
    }
  });

  it('is shown from what the server knows when its start is not loaded, and gets its place later', () => {
    const recent = work.slice(8, 10);
    const known = [activityOf({ turnId: TURN, id: 'a' }), activityOf({ turnId: TURN, id: 'b' })];
    const cut = receive(
      EMPTY_TIMELINE,
      snapshot({ timeline: stored(recent, 9), hasMore: true, activities: known }),
    );
    expect(outline(cut)).toEqual([['a running (Looking)', 'b running (create_issue running -)']]);
    const all = reduce(cut, { type: 'earlier', before: 9, events: stored(work.slice(0, 8)), hasMore: false });
    expect(outline(all)[1]).toEqual([
      'Two agents. ',
      'a running (Looking)',
      'b running (create_issue running -)',
    ]);
    // What an unknown one did is not worth a guess.
    const unknown = receive(EMPTY_TIMELINE, snapshot({ timeline: stored([says('z', 'Hm')]) }));
    expect(unknown.items).toEqual([]);
  });

  it('keeps a question with the one that asks, and closes it together with it', () => {
    const asked = approval({ callId: 'inner', source: 'harness', activityId: 'a' });
    const asking = start(activity('a'), inside('a', requested('inner')), {
      ...{ v: 1, type: 'approval.required', turnId: TURN, approval: asked },
    });
    expect(outline(asking)).toEqual([['a running (create_issue running pending)']]);
    expect(pendingApprovals(asking)).toEqual([asked]);
    const stopped = receive(asking, activity('a', { status: 'cancelled', ending: 'stopped_by_user' }));
    expect(outline(stopped)).toEqual([['a cancelled (create_issue stopped expired)']]);
    // Nobody may miss a question, not even one of an agent that the page does not know.
    const lost = approval({ callId: 'other', activityId: 'z' });
    const outside = receive(EMPTY_TIMELINE, snapshot({ pendingApprovals: [lost] }));
    expect(outline(outside)).toEqual([['approval pending']]);
  });

  it('knows whether the agent waits, live and from a snapshot', () => {
    expect(activeTurn(start(...work.slice(0, 14)))?.waiting).toBe(true);
    expect(activeTurn(start(...work.slice(0, 18)))?.waiting).toBe(false);
    const opened = snapshot({ activeTurn: { id: TURN, status: 'running', waiting: true } });
    expect(activeTurn(receive(EMPTY_TIMELINE, opened))?.waiting).toBe(true);
  });

  it('runs again under the same ID', () => {
    const again = start(
      activity('a'),
      says('a', 'one'),
      activity('a', ended),
      activity('a'),
      says('a', 'two'),
    );
    expect(outline(again)).toEqual([['a running (one, two)']]);
    expect(again.activities).toHaveLength(1);
  });
});

it('follows repositories that are added, cloned again and removed between turns', () => {
  const failed = receive(
    start(repositoryStatus('cloned')),
    { v: 1, type: 'repository.added', repository: added },
    addedStatus('cloning'),
    addedStatus('failed'),
  );
  expect(failed.items.slice(1)).toMatchObject([
    { notice: { type: 'repository_added', fullName: 'acme/api' } },
    { notice: { type: 'repository', state: 'failed' } },
  ]);
  // Late news of a clone that is over.
  expect(receive(failed, progressed('files', 10)).items).toEqual(failed.items);
  const half = receive(failed, addedStatus('cloning'), progressed('history', 50));
  expect(half.items.at(-1)).toMatchObject({
    notice: { state: 'cloning', progress: { phase: 'history', percent: 50 } },
  });
  // Another try is news of its own.
  const again = receive(failed, addedStatus('cloning'), addedStatus('cloned'));
  expect(again.items.slice(2)).toMatchObject([
    { notice: { state: 'failed' } },
    { notice: { state: 'cloned' } },
  ]);
  expect(again.session?.repositories).toMatchObject([
    { fullName: 'acme/web' },
    { fullName: 'acme/api', status: 'ready' },
  ]);
  const removed = receive(again, {
    ...{ v: 1, type: 'repository.removed', deleteFiles: false },
    repository: { ...added, status: 'ready' },
  });
  expect(removed.session?.repositories).toMatchObject([{ fullName: 'acme/web' }]);
  expect(removed.items.at(-1)).toMatchObject({ notice: { type: 'repository_removed' } });
});
