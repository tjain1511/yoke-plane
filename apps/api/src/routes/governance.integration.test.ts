import type { ConnectorDetail, Session, SessionDefaults, UsageReport } from '@yoke/contracts';
import { UsageReport as UsageReportSchema } from '@yoke/contracts';
import { trackUsage, withTenant } from '@yoke/db';
import { monthOf } from '@yoke/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';
import { bootMachine, moveMachine, RawRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const PER_USER = 'quota.maxConcurrentSessionsPerUser';
const TOTAL = 'quota.maxConcurrentSessionsPerOrganization';
const BUDGET = 'budget.monthlyMachineHours';

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
const signIn = async () => {
  [admin, member, member2] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
  ]);
};
beforeAll(async () => {
  api = await startTestApi();
  await signIn();
});
afterAll(() => api.close());
beforeEach(async () => {
  const { owner } = api.db;
  await owner.deleteFrom('settings_values').execute();
  await owner.deleteFrom('usage_segments').execute();
  await owner.deleteFrom('usage_records').execute();
  await owner.updateTable('sessions').set({ status: 'archived' }).execute();
  await owner.updateTable('turns').set({ status: 'cancelled' }).execute();
  await owner.updateTable('session_vms').set({ status: 'failed', destroyed_at: null }).execute();
});

const set = async (...changes: object[]) => {
  const answer = await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes });
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
};
const create = (browser: TestBrowser, extra: object = {}) =>
  browser.post<Session & { error?: { code: string; details?: object } }>(`${ORG}/sessions`, {
    projectId: api.acme.projectId,
    harness: 'fake',
    ...extra,
  });
const say = (browser: TestBrowser, sessionId: string) =>
  browser.post<{ error?: { code: string } }>(`${ORG}/sessions/${sessionId}/messages`, { body: 'go on' });

describe('limits of one session', () => {
  it('are taken within the caps, and refused beyond them', async () => {
    await set(
      { key: 'session.maxLifetimeSeconds', cap: 3600 },
      { key: 'session.idleTimeoutSeconds', locked: true },
    );
    const { body } = await create(member, { maxLifetimeSeconds: 1800 });
    expect(body.effective).toMatchObject({
      maxLifetimeSeconds: 1800,
      sources: { 'vm.max_lifetime': 'session' },
    });
    expect(await create(member, { maxLifetimeSeconds: 3601 })).toMatchObject({
      status: 422,
      body: {
        error: {
          code: 'not_allowed_by_policy',
          details: { setting: 'session.maxLifetimeSeconds', scope: 'organization', cap: 3600 },
        },
      },
    });
    expect(await create(member, { idleTimeoutSeconds: 10 })).toMatchObject({
      status: 422,
      body: { error: { code: 'setting_locked', details: { scope: 'organization' } } },
    });
    expect((await create(member, { idleTimeoutSeconds: 0 })).status).toBe(400);
    const plain = await create(member);
    expect(plain.body.effective).toMatchObject({
      maxLifetimeSeconds: 3600,
      sources: { 'vm.max_lifetime': 'organization' },
    });
  });
});

describe('harnesses and provider profiles', () => {
  it('stops new turns of a harness that was turned off', async () => {
    const session = await api.createSession(member);
    await set({ key: 'harness.enabled', value: [] });
    expect((await create(member)).body.error?.code).toBe('harness_not_enabled');
    expect((await say(member, session.id)).body.error?.code).toBe('harness_not_enabled');
  });

  it('uses only the allowed profiles', async () => {
    const other = await api.db.owner
      .insertInto('provider_profiles')
      .values({
        id: crypto.randomUUID(),
        organization_id: api.acme.organizationId,
        project_id: null,
        kind: 'local',
        name: `other-${crypto.randomUUID()}`,
        disabled_at: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await api.db.owner
      .insertInto('provider_profile_versions')
      .columns(['id', 'organization_id', 'profile_id', 'version', 'config', 'capabilities'])
      .expression((eb) =>
        eb
          .selectFrom('provider_profile_versions')
          .select((version) => [
            version.val(crypto.randomUUID()).as('id'),
            'organization_id',
            version.val(other.id).as('profile_id'),
            'version',
            'config',
            'capabilities',
          ])
          .where('id', '=', api.acme.profileVersionId),
      )
      .execute();
    await set({ key: 'provider.allowedProfileIds', value: [other.id] });
    expect((await create(member, { providerProfileId: api.acme.profileId })).body.error).toMatchObject({
      code: 'not_allowed_by_policy',
      details: { setting: 'provider.allowedProfileIds', scope: 'organization' },
    });
    const { body } = await create(member);
    expect(body.provider?.id).toBe(other.id);

    // Without a choice: the default of the settings, and nothing is guessed among several.
    const defaults = async () => (await member.get<SessionDefaults>(`${ORG}/session-defaults`)).body.provider;
    expect(await defaults()).toMatchObject({ allowedProfileIds: [other.id] });
    await set({ key: 'provider.allowedProfileIds', value: [] });
    expect((await create(member)).body.provider?.id).toBe(api.acme.profileId);
    await set({ key: 'provider.defaultProfileId', value: other.id });
    expect((await create(member)).body.provider?.id).toBe(other.id);
    expect((await defaults()).defaultProfileIds).toEqual({ fake: other.id });
    await set({ key: 'provider.defaultProfileId', value: null });
    const kindOfAll = (kind: 'local' | 'daytona') =>
      api.db.owner
        .updateTable('provider_profiles')
        .set({ kind })
        .where('id', 'in', [other.id, api.acme.profileId])
        .execute();
    await kindOfAll('daytona');
    expect((await create(member)).body.error?.code).toBe('provider_incompatible');
    expect((await defaults()).defaultProfileIds).toEqual({ fake: null });
    await kindOfAll('local');
  });
});

describe('connectors', () => {
  const connector = (scope: string, extra: object = {}) => ({
    name: `c${crypto.randomUUID().slice(0, 8)}`,
    displayName: 'C',
    scope,
    transport: 'http',
    url: 'https://mcp.test',
    auth: 'none',
    ...extra,
  });
  const add = (browser: TestBrowser, body: object) =>
    browser.post<ConnectorDetail & { error?: { code: string } }>(`${ORG}/connectors`, body);

  it('start with the default effect, which a lock makes the only one', async () => {
    const policy = { defaultEffect: 'allow', allowReadOnly: true, locked: false };
    expect((await add(admin, connector('organization'))).body.policy.defaultEffect).toBe('ask');
    const chosen = await add(admin, connector('organization', { policy }));
    expect(chosen.body.policy).toEqual(policy);
    await set({ key: 'connector.defaultEffect', value: 'deny', locked: true });
    const { body } = await add(admin, connector('organization'));
    expect(body.policy).toEqual({ defaultEffect: 'deny', allowReadOnly: false, locked: false });
    expect((await add(admin, connector('organization', { policy }))).body.error?.code).toBe('setting_locked');
    const path = `${ORG}/connectors/${body.id}`;
    const loosen = await admin.call('PATCH', path, { policy });
    expect(loosen.body.error.code).toBe('setting_locked');
    const rename = await admin.call('PATCH', path, { policy: { ...policy, defaultEffect: 'deny' } });
    expect(rename.status).toBe(200);
  });

  it('may be the shared ones only', async () => {
    const mine = await add(member, connector('personal'));
    const session = await api.createSession(member, { connectorIds: [mine.body.id] });
    await set({ key: 'connector.allowPersonal', value: false });
    expect((await add(member, connector('personal'))).body.error?.code).toBe('not_allowed_by_policy');
    const again = await create(member, { connectorIds: [mine.body.id] });
    expect(again.body.error?.code).toBe('not_allowed_by_policy');
    // A session that has it keeps it.
    const kept = await member.call('PUT', `${ORG}/sessions/${session.id}/connectors`, {
      connectorIds: [mine.body.id],
    });
    expect(kept.status).toBe(200);
  });
});

describe('tools and approvals', () => {
  it('follow the settings the session was created with', async () => {
    await set(
      { key: 'tools.builtinEffect', value: 'deny', locked: true },
      { key: 'session.approvalTimeoutSeconds', value: 42 },
    );
    const { body: session } = await create(member, { firstMessage: 'hello' });
    await set({ key: 'tools.builtinEffect', value: 'allow' });
    const { machine, token } = await bootMachine(api, session.id);
    const runtime = await RawRuntime.connect(api, token);
    const start = await runtime.next('turn.start');
    expect(start.toolRules).toEqual([{ server: '*', tool: '*', effect: 'deny' }]);
    runtime.event(start.turnId, 1, {
      type: 'approval.required',
      approvalId: 'a',
      callId: 'c',
      server: 'shell',
      tool: 'run',
      args: {},
    });
    await runtime.next('turn.ack');
    const approval = await api.db.owner
      .selectFrom('approvals')
      .select('expires_at')
      .where('session_id', '=', session.id)
      .executeTakeFirstOrThrow();
    expect(approval.expires_at.getTime()).toBe(api.clock.now().getTime() + 42_000);
    runtime.drop();
    expect(machine.sessionId).toBe(session.id);
  });
});

describe('quotas', () => {
  it('count sessions with a machine or a turn, per person and in total', async () => {
    await set({ key: PER_USER, value: 1 }, { key: TOTAL, value: 2 });
    const idle = await create(member);
    const first = await create(member, { firstMessage: 'go' });
    expect(first.status).toBe(201);
    const second = await create(member, { firstMessage: 'go' });
    expect(second).toMatchObject({
      status: 429,
      body: {
        error: {
          code: 'quota_exceeded',
          details: { setting: PER_USER, scope: 'organization', limit: 1, used: 1 },
        },
      },
    });
    // Neither does a session that exists get a second place, while the first one keeps its own.
    expect((await say(member, idle.body.id)).body.error?.code).toBe('quota_exceeded');
    expect((await say(member, first.body.id)).status).toBe(202);
    expect((await create(member2, { firstMessage: 'go' })).status).toBe(201);
    const third = await create(admin);
    expect(third.body.error?.details).toMatchObject({ setting: TOTAL });
    await member.post(`${ORG}/sessions/${first.body.id}/end`);
    expect((await create(member, { firstMessage: 'go' })).status).toBe(201);
  });

  it('hold when many requests come at once', async () => {
    await set({ key: PER_USER, value: 3 });
    const answers = await Promise.all(range(10).map(() => create(member, { firstMessage: 'go' })));
    const statuses = answers.map(({ status }) => status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(3);
    expect(statuses.filter((status) => status === 429)).toHaveLength(7);
  });

  const range = (count: number) => Array.from({ length: count }, (_, index) => index);
});

describe('the budget', () => {
  it('stops new sessions and machines when it is used up, and starts again with the month', async () => {
    // From the start of a month, so that the hours below fall into one.
    const { to } = monthOf(api.clock.now());
    api.clock.advance((to.getTime() - api.clock.now().getTime()) / 1000 + 60);
    // Early in a long month that is further away than the end of a web session.
    await signIn();
    const { body: session } = await create(member, { firstMessage: 'go' });
    const { body: waiting } = await create(member2);
    const { machine } = await bootMachine(api, session.id);
    const running = await moveMachine(api, machine, ['runtime_connected']);
    await set({ key: BUDGET, value: 2 });
    api.clock.advance(7_100);
    expect((await create(member)).status).toBe(201);
    api.clock.advance(100);
    expect(await create(member)).toMatchObject({
      status: 429,
      body: {
        error: { code: 'budget_exceeded', details: { setting: BUDGET, scope: 'organization', limit: 2 } },
      },
    });
    // It would need a machine. The one that runs goes on.
    expect((await say(member2, waiting.id)).body.error?.code).toBe('budget_exceeded');
    expect((await say(member, session.id)).status).toBe(202);
    const report = await admin.get<UsageReport>(`${ORG}/usage?owner=all&groupBy=harness`);
    expect(report.body).toMatchObject({
      rows: [{ key: 'fake', runningSeconds: 7_200, machines: 1 }],
      budget: { monthlyMachineHours: 2, usedMachineHours: 2, exceeded: true },
    });
    await moveMachine(api, running, ['end', 'gone']);
    const next = monthOf(api.clock.now()).to;
    api.clock.advance((next.getTime() - api.clock.now().getTime()) / 1000);
    await signIn();
    expect((await create(member)).status).toBe(201);
  });
});

describe('usage', () => {
  it('is for admins, and for everybody about themselves', async () => {
    const { body: session } = await create(member, { firstMessage: 'go' });
    const { machine } = await bootMachine(api, session.id);
    api.clock.advance(3_600);
    const from = new Date(api.clock.now().getTime() - 4_000_000).toISOString();
    const usage = (browser: TestBrowser, query: string) =>
      browser.get<UsageReport>(`${ORG}/usage?from=${from}&${query}`);
    expect((await usage(member, 'owner=all')).status).toBe(403);
    const mine = await usage(member, 'groupBy=project');
    expect(UsageReportSchema.parse(mine.body)).toEqual(mine.body);
    expect(mine.body.rows).toMatchObject([
      { key: api.acme.projectId, runningSeconds: 3_600, pausedSeconds: 0, estimatedCostMicros: null },
    ]);
    expect((await usage(member2, 'groupBy=project')).body.rows.every((row) => row.machines === 0)).toBe(true);
    await set({ key: 'usage.hourlyRateMicros', value: { [api.acme.profileId]: 250_000 } });
    const all = await usage(admin, 'owner=all&groupBy=user');
    expect(all.body.rows.find((row) => row.label === 'member')).toMatchObject({
      runningSeconds: 3_600,
      estimatedCostMicros: 250_000,
    });
    expect((await usage(admin, 'groupBy=nope')).status).toBe(400);
    // Being told again changes nothing.
    await withTenant(api.db.app, api.acme, (trx) =>
      trackUsage(trx, api.acme, { machineId: machine.id, status: 'booting', now: api.clock.now() }),
    );
    expect(await api.db.owner.selectFrom('usage_segments').selectAll().execute()).toHaveLength(1);
  });

  it('counts the sessions that the quotas count', async () => {
    const busy = async (browser: TestBrowser) =>
      (await browser.get<UsageReport>(`${ORG}/usage`)).body.busySessions;
    const before = await busy(member);
    await create(member); // Holds nothing until somebody writes.
    expect(await busy(member)).toEqual(before);
    await create(member, { firstMessage: 'waits' });
    await create(member2, { firstMessage: 'waits' });
    expect(await busy(member)).toEqual({
      organization: before.organization + 2,
      caller: before.caller + 1,
    });
    await set({ key: PER_USER, value: before.caller + 1 });
    expect((await create(member, { firstMessage: 'one too many' })).status).toBe(429);
    await set({ key: PER_USER, value: before.caller + 2 });
    expect((await create(member, { firstMessage: 'fits' })).status).toBe(201);
  });
});
