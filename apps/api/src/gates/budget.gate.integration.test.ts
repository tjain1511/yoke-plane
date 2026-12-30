import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { CreatedApiToken, Session, WebhookEndpointView } from '@yoke/contracts';
import { signBody } from '@yoke/secrets';
import { gateReport } from '@yoke/testing/report';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';
import { bootMachine, moveMachine } from '../testing/runtime.ts';

// Rollout gate 4, the api's part: no way to a session or a machine goes around the quotas and the
// budget, however many come at once. The worker's part is in apps/worker/src/gates.

const ORG = '/api/v1/orgs/acme';
const PER_USER = 'quota.maxConcurrentSessionsPerUser';
const TOTAL = 'quota.maxConcurrentSessionsPerOrganization';
const BUDGET = 'budget.monthlyMachineHours';
const SECRET = 'synthetic-budget-webhook-secret';
/** `YOKE_GATE_ROUNDS` makes a longer search for races. */
const ROUNDS = Number(process.env['YOKE_GATE_ROUNDS'] ?? 10);

const report = gateReport('Gate 4: parallel requests at a quota');
let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let program: TestBrowser;
let mcp: Client;
let webhook: WebhookEndpointView;

const signIn = async () => {
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
};
beforeAll(async () => {
  const plenty = {
    YOKE_API_TOKEN_RATE_PER_MINUTE: '100000',
    YOKE_API_ORGANIZATION_RATE_PER_MINUTE: '100000',
  };
  api = await startTestApi({ env: plenty });
  await signIn();
  const token = await admin.post<CreatedApiToken>('/api/v1/me/tokens', {
    organizationId: api.acme.organizationId,
    name: 'Program',
    scopes: ['session.create', 'session.read_own', 'session.message', 'session.end', 'project.read'],
  });
  expect(token.status, JSON.stringify(token.body)).toBe(201);
  program = api.program(token.body.token);
  mcp = new Client({ name: 'test', version: '1' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(`${api.url}/mcp/v1/manage`), {
      requestInit: { headers: { authorization: `Bearer ${token.body.token}` } },
    }),
  );
  const created = await admin.post<WebhookEndpointView>(`${ORG}/webhooks`, {
    name: 'Hook',
    projectId: api.acme.projectId,
    harness: 'fake',
    promptTemplate: 'Go',
    secret: SECRET,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  webhook = created.body;
});
beforeEach(async () => {
  const { owner } = api.db;
  await owner.deleteFrom('settings_values').execute();
  await clear();
});
afterAll(async () => {
  await mcp.close();
  await api.close();
  report.print();
});

/** As if everything that ran so far had ended. */
async function clear() {
  const { owner } = api.db;
  await owner.deleteFrom('usage_segments').execute();
  await owner.deleteFrom('usage_records').execute();
  await owner.updateTable('turns').set({ status: 'cancelled' }).execute();
  await owner.updateTable('session_vms').set({ status: 'failed', destroyed_at: null }).execute();
}
const set = async (...changes: object[]) => {
  const answer = await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes });
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
};

/** `ok`, or the code of the refusal. */
type Outcome = string;
interface Body {
  error?: { code: string };
}
const outcome = ({ status, body }: { status: number; body: Body }): Outcome =>
  status < 300 ? 'ok' : (body.error?.code ?? String(status));
const tool = async (name: string, args: Record<string, unknown>): Promise<Outcome> => {
  const { isError, content } = (await mcp.callTool({ name, arguments: args })) as CallToolResult;
  if (!isError) return 'ok';
  const text = content.map((part) => (part.type === 'text' ? part.text : '')).join('');
  return /quota_exceeded|budget_exceeded/.exec(text)?.[0] ?? text;
};
const input = () => ({ projectId: api.acme.projectId, harness: 'fake', firstMessage: 'go' });

/** Every way to a new session. All act as the admin, except the last. */
const STARTS = {
  browser: async () => outcome(await admin.post<Body>(`${ORG}/sessions`, input())),
  token: async () => outcome(await program.post<Body>(`${ORG}/sessions`, input())),
  webhook: async () => {
    const body = JSON.stringify({ n: randomUUID() });
    const response = await fetch(`${api.url}${webhook.path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'yoke-signature': signBody(SECRET, body, api.clock.now()),
        'yoke-delivery-id': randomUUID(),
      },
      body,
    });
    return outcome({ status: response.status, body: (await response.json()) as Body });
  },
  mcp: () => tool('create_session', input()),
  'another person': async () => outcome(await member.post<Body>(`${ORG}/sessions`, input())),
};
/** Every way to another turn of a session that exists. */
const MESSAGES: Record<string, (sessionId: string) => Promise<Outcome>> = {
  browser: async (id) => outcome(await admin.post<Body>(`${ORG}/sessions/${id}/messages`, { body: 'go' })),
  token: async (id) => outcome(await program.post<Body>(`${ORG}/sessions/${id}/messages`, { body: 'go' })),
  mcp: (sessionId) => tool('send_message', { sessionId, body: 'go', wait: false }),
};
const starts = Object.entries(STARTS);
const messages = Object.entries(MESSAGES);
const count = (outcomes: Outcome[], wanted: Outcome) => outcomes.filter((o) => o === wanted).length;
const queued = async () =>
  (await api.db.owner.selectFrom('turns').select('id').where('status', '=', 'queued').execute()).length;

/** A session of the admin whose machine is in the state after these events. */
async function sessionWith(...events: Parameters<typeof moveMachine>[2]): Promise<Session> {
  const session = await api.createSession(admin, { firstMessage: 'go' });
  const { machine } = await bootMachine(api, session.id);
  await moveMachine(api, machine, ['runtime_connected', ...events]);
  await api.db.owner
    .updateTable('turns')
    .set({ status: 'completed' })
    .where('session_id', '=', session.id)
    .execute();
  return session;
}

describe('gate 4: quotas', () => {
  it.each([
    ['of the organization', TOTAL, starts],
    ['of a person', PER_USER, starts.filter(([way]) => way !== 'another person')],
  ])(
    '%s admit exactly the allowed number, whichever way requests come at once',
    async (_whose, key, ways) => {
      for (let round = 0; round < ROUNDS; round++) {
        const limit = 1 + (round % 4);
        await clear();
        await set({ key, value: limit });
        const outcomes = await Promise.all(
          Array.from(
            { length: 12 },
            (_, index) => ways[(index + round) % ways.length]?.[1]() ?? Promise.resolve(''),
          ),
        );
        expect([count(outcomes, 'ok'), count(outcomes, 'quota_exceeded')], outcomes.join()).toEqual([
          limit,
          12 - limit,
        ]);
        expect(await queued()).toBe(limit);
      }
      report.add(`${key}: ${String(ROUNDS)} rounds of 12 parallel starts, exact each time`);
    },
  );

  it('count sessions made without a message when their first messages come at once', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await clear();
      await set({ key: TOTAL, value: null }, { key: PER_USER, value: 2 });
      const sessions = await Promise.all(Array.from({ length: 6 }, () => api.createSession(admin)));
      const outcomes = await Promise.all(
        sessions.map(({ id }, index) => messages[index % messages.length]?.[1](id) ?? Promise.resolve('')),
      );
      expect([count(outcomes, 'ok'), count(outcomes, 'quota_exceeded')], outcomes.join()).toEqual([2, 4]);
      expect(await queued()).toBe(2);
    }
    report.add(`first messages: ${String(ROUNDS)} rounds of 6 at a quota of 2, exact each time`);
  });

  it('do not stop the next message of a session that has its place', async () => {
    const running = await sessionWith();
    await set({ key: PER_USER, value: 1 });
    expect(await STARTS.browser()).toBe('quota_exceeded');
    expect(await MESSAGES['browser']?.(running.id)).toBe('ok');
  });
});

describe('gate 4: the budget', () => {
  // From the start of a month, so that all the hours below fall into one.
  beforeAll(async () => {
    const now = api.clock.now();
    const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    api.clock.advance((next - now.getTime()) / 1_000 + 60);
    await signIn();
  });

  /** Uses two hours, which is the budget. */
  async function useUp() {
    const running = await sessionWith();
    const paused = await sessionWith('idle_deadline', 'paused');
    const waiting = await api.createSession(admin);
    await set({ key: BUDGET, value: 2 });
    api.clock.advance(2 * 3_600);
    return { running, paused, waiting };
  }

  it.each(starts)('stops new sessions: %s', async (_way, start) => {
    await useUp();
    expect(await start()).toBe('budget_exceeded');
    await set({ key: BUDGET, value: 100 });
    expect(await start()).toBe('ok');
  });

  it.each(messages)('stops sessions that need a machine or have a paused one: %s', async (_way, send) => {
    const { running, paused, waiting } = await useUp();
    expect(await send(waiting.id)).toBe('budget_exceeded');
    expect(await send(paused.id)).toBe('budget_exceeded');
    // It uses hours either way, and goes on.
    expect(await send(running.id)).toBe('ok');
    await set({ key: BUDGET, value: 100 });
    expect(await send(waiting.id)).toBe('ok');
    expect(await send(paused.id)).toBe('ok');
  });
});
