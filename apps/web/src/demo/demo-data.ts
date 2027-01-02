import type {
  AuditEntry,
  EffectiveSessionSettings,
  MachineView,
  Me,
  Message,
  Project,
  Session,
  SessionListItem,
  SessionProvider,
  SessionUsage,
  StoredSessionEvent,
  TurnCost,
  UserRef,
} from '@yoke/contracts';
import { DEMO_IMAGE } from './demo-images.ts';

/** Invented people and work. Used by the demo mode and by tests, never by a normal build. */
const id = (group: string, number: number) =>
  `00000000-0000-4000-8${group}-${String(number).padStart(12, '0')}`;

export { id as demoId };

export const USER_ID = id('001', 1);
export const COLLEAGUE_ID = id('001', 2);
export const PROJECT_ID = id('003', 1);
const PLATFORM_ID = id('003', 2);

export const ME: Me = {
  user: { id: USER_ID, email: 'ada@example.test', displayName: 'Ada Lovelace' },
  organizations: [
    { id: id('002', 1), slug: 'acme', name: 'Acme', role: 'admin' },
    { id: id('002', 2), slug: 'globex', name: 'Globex Research', role: 'member' },
    { id: id('002', 3), slug: 'initech', name: 'Initech', role: 'viewer' },
  ],
  activeOrganizationSlug: null,
  csrfToken: 'demo-csrf-token',
};

const PEOPLE: Record<string, UserRef> = {
  [USER_ID]: ME.user,
  [COLLEAGUE_ID]: { id: COLLEAGUE_ID, email: 'grace@example.test', displayName: 'Grace Hopper' },
};
export const personOf = (userId: string | null): UserRef | null => PEOPLE[userId ?? ''] ?? null;
export const listed = (session: Session): SessionListItem => ({
  ...session,
  owner: personOf(session.ownerUserId),
  ...{ pinned: false, unread: false, awaitingApproval: false },
  state: session.status === 'archived' ? 'archived' : session.machine?.working ? 'working' : 'idle',
  turnFailure: null,
});

export const LIMITS: EffectiveSessionSettings = {
  idleTimeoutSeconds: 900,
  maxLifetimeSeconds: 604_800,
  sources: { 'vm.idle_timeout': 'platform', 'vm.max_lifetime': 'organization' },
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Times relative to when the page was opened, so the demo never looks old. */
export const timestamps = (now: number) => (offsetMs: number) => new Date(now + offsetMs).toISOString();

export const machine = (now: number, change: Partial<MachineView> = {}): MachineView => {
  const at = timestamps(now);
  return {
    generation: 1,
    status: 'running',
    createdAt: at(-2 * HOUR),
    lifetimeDeadlineAt: at(7 * DAY - 2 * HOUR),
    idleDeadlineAt: at(12 * MINUTE),
    working: false,
    willLoseWork: false,
    failure: null,
    ...change,
  };
};

export const SESSION_IDS = {
  streaming: id('004', 1),
  approval: id('004', 2),
  failed: id('004', 3),
  paused: id('004', 4),
  expiring: id('004', 5),
  replaced: id('004', 6),
  colleague: id('004', 7),
  archived: id('004', 8),
  secrets: id('004', 9),
  palette: id('004', 10),
  onboarding: id('004', 11),
  starting: id('004', 12),
  stopping: id('004', 13),
  broken: id('004', 14),
  waking: id('004', 15),
  waiting: id('004', 16),
  cleared: id('004', 17),
  compacted: id('004', 18),
} as const;
export type DemoSessionName = keyof typeof SESSION_IDS;

const LOCAL: SessionProvider = { id: id('010', 3), kind: 'local', name: 'Local', canPause: true };
const DAYTONA: SessionProvider = { id: id('010', 1), kind: 'daytona', name: 'team-eu', canPause: true };
/** Its machines cannot be paused, so nothing of them is left. */
const RAILWAY: SessionProvider = { id: id('010', 7), kind: 'railway', name: 'team-apps', canPause: false };

export function sessions(now: number): Session[] {
  const at = timestamps(now);
  const session = (
    name: DemoSessionName,
    title: string,
    lastActivityMs: number,
    change: Partial<Session> = {},
  ): Session => ({
    id: SESSION_IDS[name],
    projectId: PROJECT_ID,
    ownerUserId: USER_ID,
    title,
    harness: 'fake',
    provider: LOCAL,
    status: 'open',
    machine: machine(now),
    effective: LIMITS,
    lastActivityAt: at(lastActivityMs),
    createdAt: at(lastActivityMs - HOUR),
    ...change,
  });
  return [
    session('streaming', 'Find out why the login test is flaky', -10_000, {
      machine: machine(now, { working: true }),
    }),
    session('approval', 'Open an issue for the broken redirect', -2 * MINUTE, {
      permissionMode: 'ask',
      harness: 'claude-code',
      harnessAccountId: id('011', 1),
      provider: DAYTONA,
      machine: machine(now, {
        working: true,
        size: {
          ...{ vcpus: 16, memoryMib: 16_384, diskMib: 65_536 },
          guaranteed: { vcpus: 4, memoryMib: 4096 },
        },
      }),
    }),
    session('failed', 'Update the database client', -25 * MINUTE),
    session('paused', 'Write the release notes for 2.4', -3 * HOUR, {
      harness: 'codex',
      provider: DAYTONA,
      machine: machine(now, { status: 'paused', idleDeadlineAt: null }),
    }),
    session('expiring', 'Prototype the export to CSV', -40 * MINUTE, {
      machine: machine(now, { lifetimeDeadlineAt: at(42 * MINUTE), willLoseWork: true }),
    }),
    session('replaced', 'Tidy up the deployment scripts', -26 * HOUR, {
      projectId: PLATFORM_ID,
      machine: machine(now, { generation: 3 }),
    }),
    session('colleague', 'Compare queue libraries', -5 * HOUR, {
      ownerUserId: COLLEAGUE_ID,
      machine: machine(now, { status: 'destroyed', idleDeadlineAt: null }),
    }),
    session('secrets', 'Check the nightly export', -50 * MINUTE, { machine: null }),
    session('palette', 'Check the contrast of every colour in the dark theme', -4 * DAY, { machine: null }),
    session('onboarding', 'Draft the onboarding guide', -16 * DAY, {
      projectId: PLATFORM_ID,
      harness: 'antigravity',
      provider: DAYTONA,
      model: 'gemini-helium',
      machine: null,
    }),
    session('starting', 'Speed up the image build', -30 * MINUTE, {
      machine: machine(now, { status: 'booting', idleDeadlineAt: null }),
    }),
    session('stopping', 'Remove the old feature flags', -35 * MINUTE, {
      machine: machine(now, { status: 'destroying', idleDeadlineAt: null }),
    }),
    session('broken', 'Migrate the queue to the new schema', -45 * MINUTE, {
      machine: machine(now, { status: 'failed', idleDeadlineAt: null, failure: 'provision_failed' }),
    }),
    session('waking', 'Explain the slow start of the worker', -32 * MINUTE, {
      machine: machine(now, { status: 'resuming', idleDeadlineAt: null }),
    }),
    session('waiting', 'Sort the icons by where they are used', -33 * MINUTE, {
      machine: machine(now, { status: 'pausing', idleDeadlineAt: null }),
    }),
    session('cleared', 'Move the import to the new parser', -55 * MINUTE, {
      provider: RAILWAY,
      machine: machine(now, { status: 'destroyed', idleDeadlineAt: null, failure: 'idle_no_pause' }),
    }),
    session('compacted', 'Split the settings page', -70 * MINUTE, {
      machine: machine(now, { status: 'destroyed', idleDeadlineAt: null }),
    }),
    session('archived', 'Rename the billing module', -9 * DAY, {
      status: 'archived',
      machine: machine(now, { status: 'destroyed', idleDeadlineAt: null }),
    }),
  ];
}

export const projects = (now: number): Project[] => [
  { id: PROJECT_ID, slug: 'website', name: 'Website', createdAt: timestamps(now)(-30 * DAY) },
  { id: PLATFORM_ID, slug: 'platform', name: 'Platform', createdAt: timestamps(now)(-20 * DAY) },
];

const HISTORY: Record<DemoSessionName, readonly (readonly [Message['role'], string])[]> = {
  streaming: [
    ['user', 'The test "redirects after login" fails about once in ten runs. Can you find out why?'],
    [
      'assistant',
      'I will run it a few times and look at the timing.\n\nThe test waits for the **cookie**, but the redirect happens one tick later:\n\n```ts\nawait waitFor(() => expect(document.cookie).toContain("session"));\nexpect(location.pathname).toBe("/start");\n```\n\nThe second line can run too early. Two ways to fix it:\n\n1. Wait for the address instead of the cookie\n2. Make the redirect part of the same step',
    ],
    ['user', 'Do the first one, then run the test a hundred times.'],
  ],
  approval: [['user', 'Please open an issue about the login redirect, with what we found.']],
  failed: [['user', 'Update the database client to the newest version and run the tests.']],
  paused: [
    ['user', 'Collect everything that was merged since 2.3 and write release notes.'],
    [
      'assistant',
      '## Release 2.4\n\n- Sessions show when their machine expires\n- Faster start for sessions with many files\n- Fixed: the redirect after login could lead to an empty page\n\n| Area | Changes |\n| --- | --- |\n| Sessions | 12 |\n| Sign-in | 3 |\n\nThe draft is in `docs/releases/2.4.md`.',
    ],
  ],
  expiring: [
    [
      'user',
      'Build a small prototype that exports the report as **CSV**, next to `src/report.ts`.\nIt should write what this query gives:\n\n```sql\nselect project, sum(input_tokens + output_tokens) as tokens from turn_usage\ngroup by project;\n```',
    ],
    [
      'assistant',
      'The prototype works: `npm run export -- --out report.csv` writes the file. It is on the branch `csv-export`, which is **not pushed yet**.\n\nThe format is chosen in [report.ts](/workspace/web/src/export/report.ts:8), the quotes are in [`src/export/csv.ts`](src/export/csv.ts), and [the summary](/workspace/outputs/summary.md) says what is tested.',
    ],
  ],
  replaced: [
    ['user', '/remember colour=blue'],
    ['assistant', 'Remembered colour'],
  ],
  colleague: [
    ['user', 'Compare three queue libraries for our worker.'],
    ['assistant', 'All three fit. The first one needs no extra server, which suits you best.'],
  ],
  archived: [
    ['user', 'Rename the billing module to invoices.'],
    ['assistant', 'Renamed, and all 214 tests pass.'],
  ],
  palette: [
    ['user', 'Which colours have too little contrast in the dark theme?'],
    ['assistant', 'Only the muted text on cards. One step lighter is enough.'],
  ],
  starting: [['user', 'The image build takes nine minutes. Find out where the time goes.']],
  stopping: [
    ['user', 'Remove the flags that every organization has.'],
    ['assistant', 'Three flags are gone, with the code that only they used.'],
  ],
  waking: [['user', 'Why does the worker need so long until it takes its first job?']],
  waiting: [['user', 'Which icons are used on one page only?']],
  cleared: [
    ['user', 'Move the import to the new parser, and keep the old one as a fallback.'],
    ['assistant', 'Done, in `src/import/parser.ts`. The old one is used when the new one fails.'],
  ],
  compacted: [
    ['user', 'Split the settings page into one file for each section.'],
    ['assistant', 'Done for the first four sections. The tests pass.'],
  ],
  broken: [['user', 'Move the jobs of the queue to the new schema.']],
  onboarding: [
    ['user', 'Draft a guide for somebody who joins the platform team.'],
    ['assistant', 'The draft is in `docs/onboarding.md`. It covers access, the first week and who to ask.'],
  ],
  secrets: [['user', 'Compare last night’s export with the numbers in the database.']],
};

export const TURN_ID = id('006', 1);

const COMPACTED = [
  'The person wants **one file for each section** of the settings page.',
  '',
  '- Done: `general.tsx`, `members.tsx`, `budgets.tsx`, `audit.tsx`',
  '- Left: `apps/web/src/features/settings/sections/a-section-with-a-rather-long-name-that-must-wrap.tsx`',
].join('\n');

/** What each turn of the demo uses, with an API key. */
export const TURN_COST: TurnCost = {
  ...{ inputTokens: 1_200, cacheReadTokens: 14_300, cacheWriteTokens: 0 },
  ...{ outputTokens: 640, reasoningTokens: 180 },
  ...{ billed: true, costMicros: 20_460, costSource: 'computed' },
};

/** With a plan, by Antigravity, which says nothing about what it wrote to the cache. */
const SUBSCRIPTION = { billed: false, unreported: ['cacheWriteTokens'] } satisfies Partial<TurnCost>;
const GEMINI = 'gemini-helium-high';

export function sessionUsage(harness?: Session['harness']): SessionUsage {
  const { billed: _, costSource: __, costMicros: price, ...tokens } = TURN_COST;
  const isPlan = harness === 'antigravity';
  const total = {
    ...tokens,
    turns: 1,
    costMicros: isPlan ? 0 : (price ?? 0),
    listPriceMicros: isPlan ? (price ?? 0) : 0,
    unpricedTurns: 0,
    partialTurns: 0,
  };
  const model = isPlan ? GEMINI : 'claude-opus-5-6';
  return { total, models: [{ ...total, key: model, label: model }] };
}

export function messages(now: number, name: DemoSessionName): Message[] {
  const history = HISTORY[name];
  return history.map(([role, body], index) => ({
    id: id('005', Object.keys(HISTORY).indexOf(name) * 100 + index + 1),
    seq: index + 1,
    role,
    body,
    turnId: index === history.length - 1 && role === 'user' ? TURN_ID : null,
    ...(name === 'approval' && role === 'user' && { attachments: [DEMO_IMAGE] }),
    createdAt: timestamps(now)((index - history.length) * MINUTE),
  }));
}

const ISSUE = {
  arguments: {
    repository: 'acme/website',
    title: 'Redirect after login is sometimes too late',
    labels: ['bug', 'login'],
  },
};
const FAILED_CALL = { connector: 'shell', tool: 'run', arguments: { command: 'npm install pg@latest' } };
const turn = { v: 1, turnId: TURN_ID } as const;

/** What else is recorded about a session, after its messages. */
const RECORDED: Partial<Record<DemoSessionName, (now: number) => StoredSessionEvent[]>> = {
  // Its machine never came, which ended the turn too.
  broken: () => [{ ...turn, type: 'turn.failed', error: 'provision_failed' }],
  streaming: () => [
    { ...turn, type: 'turn.started' },
    {
      ...{ ...turn, type: 'hook.ran', plugin: 'delivery', event: 'SessionStart' },
      ...{ ok: true, exitCode: 0, durationMs: 38, output: 'Follow the plan of the team.' },
    },
    { ...turn, type: 'command.used', command: 'delivery:ship' },
    { ...turn, type: 'skill.used', skill: 'review-change', callId: '0' },
    {
      ...turn,
      type: 'tool.requested',
      callId: '1',
      connector: 'files',
      tool: 'edit',
      arguments: { path: 'src/login.test.ts', line: 48 },
    },
    { ...turn, type: 'tool.completed', callId: '1', ok: true, text: '1 line changed' },
    {
      ...turn,
      type: 'connector.denied',
      connector: 'github',
      tool: 'force_push',
      reason: 'the policy does not allow this tool',
      code: 'policy_locked',
    },
    {
      ...turn,
      type: 'tool.requested',
      callId: '2',
      connector: 'shell',
      tool: 'run',
      arguments: { command: 'npm test -- login', runs: 100 },
    },
  ],
  approval: (now) => [
    { ...turn, type: 'turn.started' },
    // As a harness reports a tool of the gateway, and as the gateway asks about it.
    {
      ...turn,
      type: 'tool.requested',
      callId: '1',
      connector: 'yoke',
      tool: 'github__create_issue',
      ...ISSUE,
    },
    {
      ...turn,
      type: 'approval.required',
      approval: {
        ...ISSUE,
        id: id('009', 1),
        callId: '7f3b0c52',
        connector: 'github',
        tool: 'create_issue',
        turnId: TURN_ID,
        source: 'gateway',
        status: 'pending',
        expiresAt: timestamps(now)(9 * MINUTE),
        answeredAt: null,
        rememberable: true,
      },
    },
  ],
  failed: () => [
    { ...turn, type: 'turn.started' },
    { ...turn, type: 'tool.requested', callId: '1', ...FAILED_CALL },
    {
      ...turn,
      type: 'tool.completed',
      callId: '1',
      ok: false,
      error: 'connect ETIMEDOUT registry.example.test:443',
    },
    { ...turn, type: 'turn.failed', error: 'The package registry could not be reached from this machine.' },
  ],
  cleared: (now) => [
    { v: 1, type: 'session.cleared', throughSeq: 2 },
    {
      ...{ v: 1, type: 'message.created' },
      message: {
        ...{ id: id('005', 9_001), seq: 3, role: 'user', turnId: null },
        ...{ body: 'Which parsers are there in `src/import`?', createdAt: timestamps(now)(-MINUTE) },
      },
    },
    {
      ...{ v: 1, type: 'message.completed', turnId: TURN_ID },
      message: {
        ...{ id: id('005', 9_002), seq: 4, role: 'assistant', turnId: TURN_ID },
        ...{ body: 'Two: `parser.ts` and `legacy-parser.ts`.', createdAt: timestamps(now)(-MINUTE) },
      },
    },
    {
      v: 1,
      type: 'machine.status',
      machine: machine(now, { status: 'destroyed', idleDeadlineAt: null, failure: 'idle_no_pause' }),
    },
  ],
  // Asked for, by a harness that says nothing about it, and by itself with everything.
  compacted: (now) => [
    {
      ...{ v: 1, type: 'conversation.compacted', turnId: TURN_ID, trigger: 'manual' },
      ...{ summary: null, tokensBefore: null, tokensAfter: null },
    },
    {
      ...{ v: 1, type: 'conversation.compacted', turnId: TURN_ID, trigger: 'auto' },
      ...{ summary: COMPACTED, tokensBefore: 180_000, tokensAfter: 6_000 },
    },
    { v: 1, type: 'machine.status', machine: machine(now, { status: 'destroyed', idleDeadlineAt: null }) },
  ],
  paused: (now) => [
    { v: 1, type: 'machine.status', machine: machine(now, { status: 'paused', idleDeadlineAt: null }) },
  ],
  secrets: () => [
    { ...turn, type: 'turn.started' },
    {
      ...turn,
      type: 'resource.changed',
      resource: { kind: 'connection', id: id('020', 8), name: 'Sandbox account' },
      problem: { code: 'sign_in_required', reason: 'its AWS sign-in has expired' },
    },
    {
      ...turn,
      type: 'connector.denied',
      connector: 'crm',
      tool: 'search_customers',
      reason: 'the sign-in has ended',
      code: 'sign_in_required',
    },
    {
      ...turn,
      type: 'turn.failed',
      error: 'The connection "Production database" cannot be used: Vault refused the credential.',
    },
  ],
  // By a harness that says nothing about what it wrote to the cache.
  expiring: () => [
    { ...turn, type: 'turn.started', model: 'fake-deep', reasoningEffort: 'high' },
    { ...turn, type: 'turn.completed', denied: [], cost: { ...TURN_COST, unreported: ['cacheWriteTokens'] } },
  ],
  // By a harness that names the model with its effort.
  onboarding: () => [
    { ...turn, type: 'turn.started', model: 'gemini-helium' },
    { ...turn, type: 'turn.model', reportedModel: GEMINI },
    { ...turn, type: 'turn.completed', denied: [], cost: { ...TURN_COST, ...SUBSCRIPTION } },
  ],
  replaced: (now) => [
    // The first one never got ready.
    { v: 1, type: 'machine.status', machine: machine(now, { status: 'booting' }) },
    {
      ...{ v: 1, type: 'machine.status' },
      machine: machine(now, { status: 'destroying', failure: 'boot_timeout' }),
    },
    {
      ...{ v: 1, type: 'machine.status' },
      machine: machine(now, { status: 'destroyed', failure: 'boot_timeout' }),
    },
    // Nobody heard what became of this one.
    { v: 1, type: 'machine.status', machine: machine(now, { status: 'booting', generation: 2 }) },
    { v: 1, type: 'machine.status', machine: machine(now, { status: 'booting', generation: 3 }) },
    { v: 1, type: 'machine.status', machine: machine(now, { generation: 3 }) },
  ],
};

/** Everything recorded about a session, oldest first. */
export const recorded = (now: number, name: DemoSessionName): StoredSessionEvent[] => [
  ...messages(now, name).map((message): StoredSessionEvent =>
    message.role === 'user'
      ? { v: 1, type: 'message.created', message }
      : { v: 1, type: 'message.completed', turnId: message.turnId ?? TURN_ID, message },
  ),
  ...(RECORDED[name]?.(now) ?? []),
];

export function audit(now: number): AuditEntry[] {
  const at = timestamps(now);
  const entries: [number, Partial<AuditEntry> & Pick<AuditEntry, 'action' | 'targetType'>][] = [
    [-2, { action: 'approval.requested', targetType: 'approval', actorKind: 'runtime', actorUserId: null }],
    [
      -12,
      { action: 'session.created', targetType: 'session', detail: { harness: 'fake', project: 'website' } },
    ],
    [-14, { action: 'machine.created', targetType: 'machine', actorKind: 'system', actorUserId: null }],
    [
      -31,
      {
        action: 'connector.call',
        targetType: 'connector',
        outcome: 'denied',
        detail: { connector: 'github', tool: 'delete_repository', reason: 'denied by policy' },
      },
    ],
    [-55, { action: 'session.message', targetType: 'session', actorUserId: COLLEAGUE_ID, outcome: 'denied' }],
    [
      -90,
      {
        action: 'machine.destroy',
        targetType: 'machine',
        actorKind: 'system',
        actorUserId: null,
        outcome: 'failed',
        detail: { attempt: 2, error: 'provider timed out' },
      },
    ],
    [-180, { action: 'user.signed_in', targetType: 'user', targetId: USER_ID }],
    [-1500, { action: 'project.created', targetType: 'project', targetId: PROJECT_ID }],
  ];
  return entries.map(([minutes, change], index) => ({
    id: id('007', index + 1),
    at: at(minutes * MINUTE),
    actorUserId: USER_ID,
    actorKind: 'user',
    targetId: id('008', index + 1),
    outcome: 'ok',
    detail: {},
    ...change,
    actor: personOf(change.actorUserId === undefined ? USER_ID : change.actorUserId),
  }));
}
