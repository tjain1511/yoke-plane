import { randomUUID } from 'node:crypto';
import type { CreatedApiToken, Session, StoredSessionEvent } from '@yoke/contracts';
import { newId } from '@yoke/db';
import { resetSessions } from '@yoke/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, currentMachine, moveMachine, startRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let viewer: TestBrowser;
/** Another local profile that is enabled. */
let other: string;

beforeAll(async () => {
  api = await startTestApi({ env: { YOKE_ENABLED_HARNESSES: 'fake,codex' } });
  [admin, member, viewer] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('viewer@example.test'),
  ]);
  other = await addProfile('second');
});
afterAll(() => api.close());
beforeEach(() => api.db.owner.deleteFrom('settings_values').execute());

const ISOLATED = { isolation: 'process', harnesses: null };
interface Options {
  capabilities?: object;
  disabled?: boolean;
  projectId?: string | null;
}
async function addProfile(
  name: string,
  { capabilities = ISOLATED, disabled = false, projectId = null }: Options = {},
): Promise<string> {
  const id = newId();
  const now = api.clock.now();
  await api.db.owner
    .insertInto('provider_profiles')
    .values({
      ...{ id, organization_id: api.acme.organizationId, kind: 'local', name },
      ...{ project_id: projectId, current_version: 1, disabled_at: disabled ? now : null },
    })
    .execute();
  await api.db.owner
    .insertInto('provider_profile_versions')
    .values({
      ...{ id: newId(), organization_id: api.acme.organizationId, profile_id: id, version: 1 },
      ...{ config: '{}', capabilities: JSON.stringify(capabilities), validated_at: now, problems: '[]' },
    })
    .execute();
  return id;
}

const pathOf = ({ id }: Pick<Session, 'id'>) => `${ORG}/sessions/${id}`;
const move = <T = Session>(browser: TestBrowser, session: Pick<Session, 'id'>, to = other, key?: string) =>
  browser.post<T>(`${pathOf(session)}/move`, { providerProfileId: to }, key);
const refusal = async (browser: TestBrowser, session: Pick<Session, 'id'>, to = other) => {
  const { status, body } = await move<{ error?: { code: string } }>(browser, session, to);
  return `${String(status)} ${body.error?.code ?? 'ok'}`;
};
const eventsOf = async (session: Pick<Session, 'id'>): Promise<StoredSessionEvent[]> => {
  const rows = await api.db.owner
    .selectFrom('events')
    .select('payload')
    .where('session_id', '=', session.id)
    .orderBy('seq')
    .execute();
  return rows.map(({ payload }) => payload);
};
const destroyJobs = (machineId: string) =>
  api.db.owner
    .selectFrom('jobs')
    .select('payload')
    .where('kind', '=', 'vm.destroy')
    .where('key', '=', machineId)
    .execute();
const setRule = async (key: string, value: unknown) => {
  const body = { scope: 'organization', changes: [{ key, value }] };
  expect((await admin.call('PUT', `${ORG}/settings`, body)).status).toBe(200);
};

it('points the session at the profile, gives its machine up at once and says so', async () => {
  const session = await api.createSession(member);
  const { machine } = await bootMachine(api, session.id);
  const answer = await move(member, session);
  expect(answer).toMatchObject({
    status: 202,
    body: { provider: { id: other, kind: 'local', name: 'second' }, machine: { status: 'destroying' } },
  });
  expect(await currentMachine(api, session.id)).toMatchObject({
    ...{ id: machine.id, generation: 1, status: 'destroying', failure: null },
    supersededAt: api.clock.now(),
  });
  expect(await destroyJobs(machine.id)).toEqual([{ payload: { machineId: machine.id, reason: 'moved' } }]);

  expect((await eventsOf(session)).slice(-3)).toMatchObject([
    { type: 'machine.status', machine: { status: 'destroying' } },
    { type: 'session.moved', from: { name: 'local' }, to: { name: 'second' } },
    { type: 'session.updated', session: { provider: { id: other } } },
  ]);
  const { version_id: versionId } = await api.db.owner
    .selectFrom('sessions')
    .select('provider_profile_version_id as version_id')
    .where('id', '=', session.id)
    .executeTakeFirstOrThrow();
  expect(versionId).not.toBe(api.acme.profileVersionId);
  expect((await api.audit()).findLast(({ action }) => action === 'session.move')).toMatchObject({
    outcome: 'ok',
    detail: {
      ...{ fromProviderProfileId: api.acme.profileId, providerProfileId: other },
      machineId: machine.id,
    },
  });
});

it('does it once for one Idempotency-Key, and refuses a second move to the same place', async () => {
  const session = await api.createSession(member);
  const key = randomUUID();
  const [first, second] = await Promise.all([
    move(member, session, other, key),
    move(member, session, other, key),
  ]);
  expect([first.status, second.status]).toEqual([202, 202]);
  expect(second.body).toEqual(first.body);
  expect((await eventsOf(session)).filter(({ type }) => type === 'session.moved')).toHaveLength(1);
  expect(await refusal(member, session)).toBe('409 conflict');
  const path = `${pathOf(session)}/move`;
  expect((await member.call('POST', path, { providerProfileId: other })).body).toMatchObject({
    error: { code: 'idempotency_key_required' },
  });
  // Back again, without ever having had a machine.
  expect((await move(member, session, api.acme.profileId)).body.provider?.name).toBe('local');
});

it('stops waiting for a machine that is on its way out already', async () => {
  const session = await api.createSession(member);
  const { machine } = await bootMachine(api, session.id);
  await moveMachine(api, machine, ['end']);
  const before = await currentMachine(api, session.id);
  api.clock.advance(60);
  expect((await move(member, session)).status).toBe(202);
  // The alert about a stuck teardown counts from when it began.
  expect(await currentMachine(api, session.id)).toMatchObject({
    ...{ status: 'destroying', statusChangedAt: before.statusChangedAt, supersededAt: api.clock.now() },
  });
});

it('is refused while a turn is queued or running, and changes nothing then', async () => {
  const session = await api.createSession(member);
  const { turnId } = await api.post(member, session.id, 'hello');
  expect(await refusal(member, session)).toBe('409 session_busy');
  expect((await member.get<Session>(pathOf(session))).body.provider?.name).toBe('local');
  expect((await member.post(`${pathOf(session)}/turns/${turnId}/interrupt`)).status).toBe(202);
  expect((await move(member, session)).status).toBe(202);

  const archived = await api.createSession(member);
  await member.call('PATCH', pathOf(archived), { status: 'archived' });
  expect(await refusal(member, archived)).toBe('409 session_closed');
});

it('refuses a profile that cannot take the session, by the rules of a new one', async () => {
  const session = await api.createSession(member);
  const elsewhere = await admin.post<{ id: string }>(`${ORG}/projects`, { slug: 'other', name: 'Other' });
  const profiles: [string, Options][] = [
    ['disabled', { disabled: true }],
    ['of another project', { projectId: elsewhere.body.id }],
    ['of unknown isolation', { capabilities: {} }],
  ];
  for (const [name, options] of profiles) {
    const id = await addProfile(name, options);
    expect(await refusal(member, session, id), name).toBe('422 provider_incompatible');
  }
  const bare = await addProfile('without codex', { capabilities: { ...ISOLATED, harnesses: [] } });
  await api.db.owner.updateTable('sessions').set({ harness: 'codex' }).where('id', '=', session.id).execute();
  expect(await refusal(member, session, bare)).toBe('422 provider_incompatible');
  expect(await refusal(member, session, randomUUID())).toBe('404 not_found');
  expect(await refusal(member, session, api.globex.profileId)).toBe('404 not_found');
  await setRule('provider.allowedProfileIds', [api.acme.profileId]);
  expect(await refusal(member, session)).toBe('422 not_allowed_by_policy');
});

it('needs a place and hours for a new machine', async () => {
  // The machines of other tests count too.
  await resetSessions(api.db.owner);
  const session = await api.createSession(member);
  await setRule('budget.monthlyMachineHours', 0);
  expect(await refusal(member, session)).toBe('429 budget_exceeded');
  await setRule('budget.monthlyMachineHours', null);

  const busy = await api.createSession(member);
  await bootMachine(api, busy.id);
  await setRule('quota.maxConcurrentSessionsPerUser', 1);
  expect(await refusal(member, session)).toBe('429 quota_exceeded');
  // Its own place is not in its way.
  expect((await move(member, busy)).status).toBe(202);
});

describe('who may move a session', () => {
  it('is who may send messages to it', async () => {
    const session = await api.createSession(member);
    expect(await refusal(admin, session)).toBe('403 forbidden');
    expect(await refusal(viewer, session)).toBe('403 forbidden');
    const foreign = await api.browser('member2@example.test');
    expect(await refusal(foreign, session)).toBe('404 not_found');
    expect((await member.get<Session>(pathOf(session))).body.provider?.name).toBe('local');
  });

  it('includes a token with the scope for messages, and no other', async () => {
    const token = async (scopes: string[]) => {
      const input = { name: scopes.join(), role: 'member', scopes };
      const { body } = await admin.post<CreatedApiToken>(`${ORG}/tokens`, input);
      return api.program(body.token);
    };
    const writer = await token(['session.create', 'session.message']);
    const session = await api.createSession(writer);
    const reader = await token(['session.create', 'session.read_own', 'session.end']);
    expect(await refusal(reader, session)).toBe('403 forbidden');
    expect((await move(writer, session)).status).toBe(202);
    expect((await api.audit()).findLast(({ action }) => action === 'session.move')?.detail).toHaveProperty(
      'tokenId',
    );
  });
});

it('goes on with the conversation on another machine, while the old one is still there', async () => {
  const session = await api.createSession(member);
  const finished = (turnId: string) =>
    until(async () => {
      const { body } = await member.get<{ status: string }>(`${pathOf(session)}/turns/${turnId}`);
      return body.status === 'completed';
    }, 'the turn to complete');
  const { token } = await bootMachine(api, session.id);
  const first = await startRuntime(api, token);
  try {
    await finished((await api.post(member, session.id, '/remember colour=teal')).turnId);
    expect((await move(member, session)).status).toBe(202);
    const { turnId } = await api.post(member, session.id, '/recall colour');
    // The old machine's runtime is still there, and must not get the turn. The worker does not wait.
    const next = await bootMachine(api, session.id);
    expect(next.machine.generation).toBe(2);
    const second = await startRuntime(api, next.token);
    try {
      await finished(turnId);
    } finally {
      await second.stop();
    }
  } finally {
    await first.stop();
  }
  const messages = await member.get<{ items: { body: string }[] }>(`${pathOf(session)}/messages`);
  expect(messages.body.items.at(-1)?.body).toBe('teal');
  const { harnessSessionRef } = await currentMachine(api, session.id);
  expect(harnessSessionRef).toMatch(/^fake-/);
  const refs = await api.db.owner
    .selectFrom('session_vms')
    .select('harness_session_ref as ref')
    .where('session_id', '=', session.id)
    .execute();
  expect(new Set(refs.map(({ ref }) => ref)).size).toBe(2);
});
